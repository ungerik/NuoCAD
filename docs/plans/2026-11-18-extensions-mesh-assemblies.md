# Plan: extensions, mesh bodies and assemblies (NuoCAD as the base of Wingwright Studio)

Written 2026-11-18 from the code of PR #14 (construction replay), merged into `main` as `c3a43e5`;
this plan builds on its project file and log loader. Studio's side was read at `e76948d`. Status:
planned; S1 (spline curves) built 2026-11-18, with ellipses and Curvature (`CHANGELOG.md`), E1 (packaging) built
2026-11-22 (`docs/library.md`), M1 (`Tessellation`, `tessellate` with a purpose) built 2026-11-23, M4 (STL and 3MF export,
`file.save_mesh`) built 2026-12-16, C1 (components) built 2026-12-18 (`CHANGELOG.md`), K4 (`solid.hole`) and L6 (`sketch.sweep`, planar linkage motion check) built 2026-12-18, X1 and X2 (STEP export and import) and M2, M3 and M5 (mesh bodies, mesh import, mesh bodies in STEP) built 2026-12-20, L5 (the bill of materials: part properties and `assembly.bom`) built 2026-12-20, A1 (occurrences) and STEP assemblies built 2026-12-20, A2 (references across components) designed 2026-12-20 (decisions 61 to 63) and its part that needs no placements built 2026-12-20 with the STEP case, the rest not built.
Revised 2026-12-01 (decision 24): components come first, as the base of assemblies and of extensions (step C1).
Three of its parts are port units seen in one picture: solids (milestone 2 of the porting guide's roadmap, §16),
parameters (milestone 3) and upstream's components, which come into the ledger's scope with C1. The rest is
NuoCAD's own.

Part libraries were added 2026-12-01 ("Decisions (owner, 2026-12-01)", "Part libraries" under
"Design", steps K4 and L1 to L6); K4 (`solid.hole`) and L6 (`sketch.sweep`) were built 2026-12-18, L5 (the bill of materials) 2026-12-20; L1 to L4 are not built yet.

The companion plan is `docs/studio-on-nuocad-plan.md` in `ungerik/WingwrightStudio`. Its steps
name the steps of this plan they wait for; this plan does not track where Studio stands. A change
to a step id or to a contract in "Design" here is a change to that plan too.

## What it is

NuoCAD becomes a base other tools build on, in two ways that share one extension definition:

- **An extension loaded into NuoCAD:** a zip of assets and compiled JavaScript written against
  NuoCAD's extension SDK. Later the same zip comes from an extension store.
- **NuoCAD embedded as a library:** the embedding app supplies the same extension code and assets
  directly.

An extension adds steps NuoCAD does not have (a wing defined by airfoils and planform), with their
own data in the design file and their own UI. The first extension is the wing builder of
Wingwright Studio. Studio embeds NuoCAD and also ships its extensions as zips for standalone
NuoCAD.

To carry an aircraft, NuoCAD also needs four things it lacks: components, triangle meshes as a
primitive, assemblies, and parameters. Components come first: an assembly is components placed in
their parents, and an extension builds its part inside a component of its own, so the part can be
placed, placed again mirrored, and reused (decision 24).

On these three rest **part libraries** (added 2026-12-01): packages of stock parts and assemblies
that are browsed, inserted as placed components and swapped, with the geometry joined to a part
following it. NuoCAD builds the mechanism and knows no aviation. Its own libraries are general
mechanical parts, fasteners first; Studio's library of RC components is a library like any other.

## What exists today

- **Five kernel operations** (`GeometryKernel`, `src/kernel/types.ts`): extrude, fillet, measure,
  topology, tessellate. No loft, revolve, mirror or boolean. (As of 2026-11-18; the boolean was
  built 2026-12-13, #45: `GeometryKernel.boolean`.)
- **A log of five entry kinds** (`src/log/document.ts`): `op`, `amend`, `retract`, `resolution`,
  `head`. An `op` or `amend` may carry `decided`, what the step decided when it landed, which
  replay applies instead of deciding again. Nothing groups entries.
- **A project file** (`src/project/container.ts`): a zip named `.nuocad` with `manifest.json`
  (`nuocad-project/1`), `log.jsonl`, `assets/<sha256>.<ext>` and `sessions/<id>.jsonl`. A reader
  keeps files it does not know and writes them back.
- **A log header** (`src/log/file.ts`): `kind`, `schema` (1), `app`, `saved`. `requires`, the list
  of op namespaces a file needs that `docs/design.md` "Log schema versioning" proposes, is not
  built.
- **A loader that refuses any command the code does not implement** (`E_LOG_UNKNOWN_COMMAND`) and
  two entries with one `operationId` (`E_LOG_DUPLICATE_OPERATION`).
- **A command catalogue generated from upstream** (`docs/cad-api.md` §1), with dispatch written by
  hand in `PilotCadOps` (`src/ops/cadops.ts`). `upstreamId` and `canonicalId` are separate fields
  and equal for every entry, so NuoCAD has no command of its own yet.
- **A core that knows no UI.** `src/kernel`, `src/sketch`, `src/ops`, `src/log` and `src/runtime`
  import nothing from `src/ui` and run under bun; the two WASM modules take their file location as
  a parameter.
- **A package that cannot be depended on** (as of 2026-11-18; E1 built it, `docs/library.md`). `package.json` was
  `private`, had no `exports`, listed replicad and planegcs under `devDependencies`, and `tsconfig.json` set `noEmit`.
- **A UI that is one app.** The viewport and the sketch tools read NuoCAD's own store
  (`src/ui/store.ts`) and carry solidcraft's look.
- **`BodyMesh`** (`src/kernel/types.ts`): what `tessellate` returns for display, with normals,
  per-face triangle ranges and edge lines. A body is always an exact OCCT solid. (As of 2026-11-18; M1
  renamed it `Tessellation` and gave `tessellate` a purpose.)
- **No parameters, no components and no assemblies.** `parameters.*` and `expr.evaluate` are
  `not_started`. A design is in effect one root component: every step, body and sketch sits in one
  frame, and nothing groups them. `docs/design.md` lists assemblies under "not in v1" and how
  assemblies reference across parts as open question 2. The ledger's scope holds none of upstream's
  `component.*` (35 commands at the `54dafd85` pin), `occurrence.*` (9), `joint.*` (21) or
  `assembly.*` (8).
- **No part library** (as of 2026-12-13). The ledger's scope leaves out upstream's `parts.*`
  (standard parts), `library.*` (appearances and materials) and `assembly.*` (with
  `assembly.bom`). `solid.hole`, `component.metadata` and `material.*` are in scope and
  `not_started`, so a body has no material yet.

## Decisions (owner, 2026-11-18)

1. **Wingwright Studio runs on NuoCAD.** This is phase 3 of `docs/design.md` ("Wingwright is
   rewritten on top of NuoCAD"), now planned. Studio has the full NuoCAD functionality for custom
   parts and adds aviation tools that produce the same NuoCAD model underneath.
2. **An extension mechanism with two delivery routes** (above), one extension definition for both.
3. **The wing builder from Studio is the first extension.** Studio takes the embedding route and
   also compiles the extension as a zip standalone NuoCAD loads.
4. **A wing is one extension step.** Its values are the wing's parameters; the extension's code
   turns them into NuoCAD steps.
5. **The steps an extension generates are ordinary log entries,** marked as owned by the extension
   step. With the extension loaded the UI shows the one extension step. Without it NuoCAD shows the
   generated steps natively and warns that the extension is missing.
6. **Owned steps cannot be edited** unless the user confirms breaking the extension's hold: from
   then on they are plain NuoCAD steps and the extension, loaded later, cannot manage them again.
7. **An extension generates the highest primitives it can** (a sketch and a loft). At worst it
   generates a triangle mesh, so the part can still be shown and 3D printed.
8. **Extensions carry semantic versions,** which decide whether a version can read a file.
9. **Extensions are signed,** so NuoCAD knows a zip comes from the claimed author.
10. **The SDK lets an extension bring UI:** construction canvases of its own, widgets and
    context-menu entries in NuoCAD's construction view, settings and parameter dialogs.
11. **User scripts are extensions.** A user writes JavaScript or TypeScript in a simple script
    editor, NuoCAD compiles TypeScript inline, and the script is managed as a user extension.
12. **Triangle meshes are a primitive:** `MeshBody` for a closed mesh, `MeshSurface` for an open
    surface with two sides. The normal UI uses them little; they come from mesh file imports and
    from extensions (decision 7).
13. **Meshes generated for display and for 3D print output are a different product,** named
    `Tessellation`. `BodyMesh` is renamed to it.
14. **Mesh import welds vertices** so a file describing a closed shape becomes a `MeshBody`.
    **The file's unit and the welding gap are never assumed:** both are inputs of the import.
15. **Later, not planned here:** UI for editing meshes, moving single vertices and brushes that
    move many through a force field or the like. The mesh primitive must not rule it out.
16. **One plan covers all of this** (this file).
17. **The port's order stays:** the sketcher first, then solids. The wing waits until the port
    reaches loft; its mirrored half waits for mirrored placements (A1).
18. **The wing builder generates a loft from lists of outline points,** a NuoCAD-own loft step
    beside upstream's `solid.loft`. **Spline curves are the sketcher's next unit.**
19. **Assemblies are built in NuoCAD,** and an aircraft is an assembly. They are not worked around
    with placement values inside extension steps.
20. **Studio's files are NuoCAD project files named `.wingwright`.** The name says the file
    assumes every Wingwright extension. NuoCAD recognises such a file by its zip structure and
    loads what the installed extensions allow. Studio has saved nothing yet, so no older format is
    read.
21. **Extensions may attach results to a design:** data that builds nothing, shown as overlays
    NuoCAD draws from data, also when the extension is missing. A result belongs to the extension
    that made it. An extension still never touches NuoCAD's scene.
22. **An embedding app installs NuoCAD as a built package pinned to a version,** published with
    each release, and never compiles it. Studio's install needs neither bun nor TypeScript 7.
23. **An occurrence may be placed mirrored** across a principal plane of its root component,
    applied after its placement. `solid.mirror` stays for mirroring a body inside one component.
    A mirror inside a builder, before placement, puts the half of anything off-centre (twin fins,
    winglets) in the wrong place; Studio mirrors after placing, across the aircraft's centre plane.
    *Revised 2026-12-20 (decision 45):* the mirror is upstream's `component.mirror`, and every
    placement stays rigid. Studio's need stands: the mirror is made after placing, across any
    plane of the design, and follows its source.
24. **Components are the base of assemblies and of extensions** (owner, 2026-12-01). They come
    before the assembly steps and before the rest of the extension steps (C1), as upstream has
    them: a component is a part inside one design, with its own origin, steps, bodies and
    sketches, and child components. An extension step that makes a part builds it inside a
    component of its own, which an assembly places like any other component.

## Decisions (owner, 2026-12-01): part libraries

Made in a planning session in Wingwright Studio's repository; the numbers continue the list above.
The design is "Part libraries".

25. **The part-library mechanism is built in NuoCAD, with no aviation knowledge in it.** NuoCAD has
    general libraries of its own: screws and other fasteners, general mechanical parts. Studio's
    library of RC components is an ordinary NuoCAD library with aviation content and loads in
    standalone NuoCAD like any other.
26. **A library is a package of part kinds and part records.** A kind declares parameters and
    named interfaces: a bolt pattern, a shaft axis, a mating face. A screw's interface is its axis
    and head seat; a motor's is its bolt pattern and propeller face. Records are data, so adding a
    part needs no code.
27. **Every library gets three functions from NuoCAD:** browse and filter; insert a part as a
    placed component; swap a part for another of the same kind.
28. **A swap keeps one chosen interface fixed in space,** and everything joined to the part
    regenerates. Whoever places a part chooses which interface; NuoCAD attaches no meaning to the
    choice.
29. **Mating features are generated from an interface** and follow the part bolted there:
    clearance holes, counterbores, a tapping drill by material. This is general mechanical
    engineering and belongs to NuoCAD.
30. **Libraries use each other.** A motor's M3 pattern and the thickness of its mount let NuoCAD's
    fastener library choose the screws, and they appear in the bill of materials.
31. **A library entry is a part or an assembly.** An assembly holds parts from other libraries and
    custom constructed parts, with the linkage between them. Outward it has what a part has
    (parameters, interfaces, one interface fixed on a swap), so it is inserted and swapped like a
    part. Inside it has typed slots ("any servo", "any motor"); changing the part in a slot
    regenerates the custom parts around it, which read the interface values of their neighbours.
32. **An assembly with every dimension a parameter is an entry too:** a generic mechanism a user
    builds by milling, turning or printing, with pins, bearings, springs and screws from NuoCAD's
    general libraries.
33. **A user's own assembly, saved with its slots and parameters, is a library entry like any
    other.** Publishing entries to other people needs the extension store, which stays out of this
    plan.
34. **An extension's context-menu entry triggers an action of the extension on the selected part
    or assembly.** This says what decision 10's context-menu entries do. The design is "UI the SDK
    offers", "Context-menu entries".

Decided 2026-12-18, each an answer to a point under "Open" below, which keeps the reasons:

35. **A library entry gets into a design as steps its insertion owns,** not as a linked design.
36. **Screws are one kind, with the head form a value of the record.** A socket head, a button
    head and a countersunk screw of one thread and length are three records of the kind, so a
    change of head form is a swap (decision 27) and the hole follows it. Upstream has one family
    per head form; its `parts.*` commands are answered from the one kind (L4).
37. **A mechanism's motion is checked by the sketch sweep read** (L6), within the limits its
    open point names, until `joint.*` is ported.
38. **A user's own library is kept in the app's storage,** as an unsigned library every design
    of that user can insert from, exported as an ordinary library zip.

## Decisions (owner, 2026-12-20): exports written to files

Asked with M4's open item (the MCP host writing an export's file) and upstream's `also_export` (Also save as). The
section "Exports written to files" below says what was built from them.

39. **The browser app writes Also save as files in a folder the person grants.** A page is given the design's file,
    never its folder, so the person grants the design's folder (`showDirectoryPicker`, Chromium) and the page keeps it
    while it is open; each Save checks that the design file is in it. Where the browser has no folder picker (Firefox,
    Safari), no folder holding the design was granted, or the design was downloaded, none are written and Save says
    why. Upstream's browser build writes none. *Amended the same day:* the owner chose "the first Save asks", but a
    browser lets one click open one picker and Save's click is spent on the design's save picker or write permission
    (code review, 2026-12-20), so the folder is granted from its own menu item, File > Choose Folder for Also Save As…,
    and Save names it when none is granted.
40. **An Also save as file is skipped while a requirement is not met,** with the export's refusal as the reason; the
    design is saved and a file already beside it stays as it was. Exporting anyway takes an explicit export, with its
    confirm (the app) or `proceed` (an agent), as `docs/design.md` decided 2026-12-18.
41. **Also save as files leave export records in the design file the same save writes:** the exports are made before
    the design file is written, so the design does not count as changed right after a save. *Amended the same day:* the
    app's Save makes them after the design file is written (its folder comes from its own menu item, decision 39), so
    the same Save writes the design file a second time with the records, of the files written only; the MCP server
    still makes them first.

## Decisions (owner, 2026-12-20): mesh bodies and mesh import

Decided 2026-12-20 for M2, M3 and M5 (mesh bodies, mesh import, mesh bodies in STEP), each as recommended:

42. **The welded mesh is not stored.** The project keeps the imported file as an asset, and replay reads it again
    and welds it with the unit and gap its step records: one source of truth and a smaller project, at about a second
    of opening per million triangles [estimated]. NuoCAD's own binary mesh asset waits for the first mesh that comes
    from no file (an extension's builder, the edits of decision 15).
43. **Mesh import reads STL, OBJ, PLY, 3MF, glTF and GLB,** upstream's formats but OpenUSD. A glTF's node tree comes
    in flat, one body per placed mesh with its transform applied, as a STEP assembly does until A1.
44. **`file.stl_to_step` converts, as upstream's does:** the mesh rebuilt as a faceted solid (coplanar triangles
    joined into flat faces, sewn within the tolerance) and written as B-rep STEP. `mesh.convert` is ported as far as
    that faceted result, so it leaves "Not in this plan"; upstream's recognised cylinders and its `reconstruct`
    method are refused as not ported.
45. **`units` may be left out for a file that states its own** (3MF, glTF): the file's unit is used and recorded on
    the step, and `units` overrides it. An STL, OBJ or PLY call without `units` is refused (decision 14).

## Decisions (owner, 2026-12-20): occurrences (A1)

Numbered after the mesh decisions 42 to 45 above.

46. **Mirroring is upstream's `component.mirror`, not a reflected placement** (revises decision 23).
    `as: instance` places the same part again, rigidly, where its mirror image stands; it takes a
    part symmetric about one of its own mid-planes, which it finds (`symmetry: auto`) or is told.
    `as: opposite_hand` makes a new part, `<name> (mirror)`, whose bodies are the exact mirror
    image and follow their source. Every placement is rigid (determinant +1), so display,
    measure, print output and references need no reversed faces.
47. **Moving a placement is not a step in the history.** `occurrence.move` amends the entry that
    made the placement (its `transform`), `.ground` its `grounded`, `.reparent` its `parent` and
    `transform` together (the world position kept). Undo takes a move back as it takes back any
    amend. The placement keys are not what an extension's builder owns, so an imported or
    generated component is moved like any other; its rebuild leaves them alone.

## Decisions (owner, 2026-12-20): references across components (A2)

Asked when STEP import (X2) landed: an import gets a component of its own, so until A2 a part
modelled elsewhere cannot use the imported faces. The design is "References across components
(A2)" under "Assemblies". Numbered 39 to 41 when taken; 61 to 63 is A2's block in "Decision numbers
reserved for open branches" below.

61. **A2 is built in two parts** (changed 2026-12-20). First answer: A2 waits for A1 and is
    built whole once occurrences exist. Later the same day the owner asked to build what waits on
    no other thread: the part that needs no placements (every component sits once at its parent's
    origin, so a reference across components is already unambiguous) is built, and the STEP case
    with it once X2 reached `main`; the frame mapping, the occurrence path and the resolved
    transforms wait for A1. A1 (#80) landed without them, so a reference into a placed component
    reads its geometry where it was modelled (`TODOS.md`).
62. **A step may change a body of another component,** as upstream allows when the body is named
    (a fillet made in the root on an imported motor's edges, a cut through a placed part,
    upstream #21156). The body stays in its own component and the step in the one it was made in.
63. **Deleting a component deletes only the steps nothing outside it uses** (reference counting),
    and warns, naming the components that still use the rest. The kept steps stay in the deleted
    component in the history before the delete: from the delete onwards the component and its
    bodies are gone, while what was built on them keeps its shape and still follows a change to
    them. Neither refused, nor a conflict, nor a cascade into other components (the three
    alternatives offered).

## Decision numbers reserved for open branches (2026-12-20)

Decisions are numbered across this whole file, and branches built in parallel kept taking the same next free
number. Each open branch that adds decisions numbers them in its own block, whatever order the branches merge in:

| Branch (step) | PR | Decisions | Numbers |
|---|---|---|---|
| `ungerik/parameters-expressions` (P1: parameters and expressions) | not yet open | 6 | 48 to 53 |
| `ungerik/linked-designs-step` (A3: linked designs, STEP update links) | #74 | 4 | 54 to 57 |
| `ungerik/body-appearances` (body colours and appearances, STEP colours) | #77 | 3 | 58 to 60 |
| `ungerik/cross-component-references` (A2: cross-component references, STEP faces) | #78 | 3 | 61 to 63 |

A branch that needs more takes the next number past 63 that is free on `main` when it merges, and so does every
new branch. A block a branch leaves unused stays a gap. When the last of these branches has merged, this section
can go.

## Open, with a recommendation each

- **Whose app shell a Studio user sees.** *Studio's shell with NuoCAD's viewport and tools
  embedded* keeps Studio's look and needs NuoCAD's UI as components that take their state from the
  host (step E8). *NuoCAD's shell with a Studio theme and the Wingwright extensions* needs a theme
  seam and E7 only, and Studio's layout becomes NuoCAD's. Recommended: the second. E8 is sized for
  the first.
- **How an extension and its steps are named.** Recommended: a reverse-domain extension id
  (`studio.wingwright.wing`) and step commands of the form `<extension id>/<step>`. The slash keeps
  them apart from upstream's dotted ids and from the id grammar `scripts/check-port-docs.sh`
  checks.
- **How several entries land and undo as one.** A change to a wing writes the new values and
  changes to several generated steps. Recommended: a `unit` field on the entries of one change,
  one `revision` advance and one undo for the unit. `docs/cad-api.md` §5 specifies `batch` with one
  `operationId` and no runtime; build the two together.
- **Where a builder runs.** Recommended: a worker of its own for each extension, apart from the
  kernel worker, with no network, a time limit, a seeded random source and no clock. A builder
  returns steps as data and needs no kernel. An extension's reads (its area of a wing, say) run
  there too, under the same rules (`docs/plans/2026-11-22-mcp-library.md`, open point 2).
- **Whether an extension adds entity kinds of its own** (a wing section, a control surface), with
  entity tables, so change reports, selectors and the candidates of an `UnresolvedReference`
  refusal cover them. Recommended: not in E2 or E3. An extension step's change report lists which
  of its values changed (`changed.values`, JSON Pointers into the values), its generated geometry
  is reported through NuoCAD's own tables, and an agent names a section by its path in the values.
  Entity kinds wait until an agent has to name one in a NuoCAD command, since an extension's table
  would join every change report and the core's contract with every extension
  (`docs/plans/2026-11-22-mcp-library.md`, open point 1).
- **What a signature covers.** Recommended: Ed25519 over a list of every file's SHA-256. The store
  ties a key to an account; a zip installed by hand shows the key's fingerprint once, pins it, and
  warns when the same extension id arrives under another key.
- **How TypeScript is compiled in the app.** NuoCAD's compiler is TypeScript 7, the native one,
  which does not run in a browser. Recommended: a type stripper for running a script, and the
  JavaScript-based TypeScript inside the script editor for checking against the SDK's types,
  loaded when the editor opens.
- **How much of upstream's assembly vocabulary to take.** *(2026-12-04: the ledger's scope is now one
  rule per namespace, so every `component.*` and `occurrence.*` id is in scope already, as
  `not_started` rows; the split below is now the order of porting them, not three scope changes.
  `joint.*` and `assembly.*` stay out until a step needs them.)* Recommended, in three widenings of the
  ledger's scope: C1 takes the component tree (`component.create`, `.activate`, `.activate.parent`,
  `.list`, `.rename`, `.delete`, `.from_bodies`, `.move_features`, `.move_bodies`, `.properties`);
  A1 takes the placements (`occurrence.copy`, `.move`, `.ground`, `.reparent`, `.properties`,
  `component.paste_new`), rigid only, with upstream's `component.mirror` (decision 46, built 2026-12-20); A3 takes the links
  (`component.insert_design`, `.update_links`, `.relink`, `.break_link`, `.links`). `joint.*` and
  `assembly.constraint.*` follow when a hinge or a tilt mechanism needs them.
- **How a step records its component.** Upstream stores `component` on each feature (0, the root,
  left out). Recommended: the same on every `op` entry, the root left out, so a log written before
  C1 reads as all-root without a migration. A component's id is the step id of the
  `component.create` entry that made it, so it is minted once, never reused, and undo, retract and
  replay treat a component like any step. Which component is active is session state, not a log
  entry: a step names its component itself, so replay never depends on what was active.
- **Whether an extension step gets a component of its own.** Recommended: the manifest says, per
  step command, `component: "own"` or `"active"`. A wing is `"own"`: its step creates the
  component and owns it, its builder works in the component's frame (the wing root at the origin),
  and placing and mirroring happen outside the builder (decision 23). A script that drills a row
  of holes is `"active"`: its steps join the component the user works in. An extension's reads and
  external commands take none.
- **The stored form of a mesh** *(decided 2026-12-20: an import stores no welded mesh, decision 42)*.
  Recommended: one binary asset per mesh with every vertex once and triangles indexing them; the format chosen when
  the first mesh comes from no file.

The points below came with part libraries (2026-12-01). "Part libraries" is written to their
recommendations.

- **How a library entry gets into a design** *(decided 2026-12-18: owned steps, decision 35)*:
  as steps the insertion owns, or as a linked design
  with parameter values (A3). Recommended: owned steps. A linked design is replayed with its
  values and written to nothing ("Assemblies"), so an extension step inside it (a mount generated
  by an extension's code) could follow a changed slot only by running its builder when the file
  opens, which "Extension steps in the log" rules out. As owned steps an entry needs nothing new
  to open without its library, to lock and to `release`. The cost is log size ("Risks"). A linked
  design stays what it is: one design kept in a file of its own and used in several.
- **What a builder may read of a step that lands after its own.** "The builder" lets a builder
  read named values of the steps its step refers to. As built, a builder sees only the steps
  before its own (`docs/plans/2026-11-22-mcp-library.md`, "Changed from the extensions plan"), and
  it runs only when its own step is created or amended. A servo is placed after the wing that
  gets its pocket, and a swap of the servo must rebuild the pocket. Recommended: a builder reads
  the interface values of any step its values refer to, wherever that step stands in the log, and
  measures only of steps before its own; a change to an interface it read runs it again in the
  same unit ("Part libraries", "What follows a part"). L2 builds both.
- **How a pocket for a placed part (a servo pocket, a wheel well) gets into a body an extension
  owns.** A plain cut through a wing is a step outside the wing's extension step, which Studio's
  analysis warns about. Recommended: the wing extension builds the pocket. The
  wing step's values name the placed part's step and where the pocket goes; its builder reads the
  part's envelope interface and generates the cut as one of its own steps. "The builder" allows
  this as written, once the point above is answered as recommended. The wing's builder must not
  read where the part is: the part is placed on the pocket's seat, and reading its place would be
  a cycle, which is refused.
- **How the library commands are named.** Upstream's `library.*` is its appearance and material
  library, and its `parts.*` inserts built-in standard parts. Recommended: NuoCAD's own commands
  under `partlib.*`, and a kind's insertion as a command of its library, `<library id>/<kind>`, so
  `describe_command` answers a kind's schema and the loader, the lock and `requires` treat an
  inserted part as they treat any extension step. The alternative, one generic insert command
  with the kind as a value, keeps `list_commands` short and gives the missing-library case a
  second code path.
- **How much of upstream's `parts.*` to take.** Recommended: its families and dimension tables as
  the first content of the fastener library, and `parts.library`, `parts.insert`, `parts.resize`
  and `parts.seats` as ported commands answered from that library, so a recipe written for
  upstream runs (L4). The ledger's scope widens by `parts.*` and `assembly.bom`;
  `component.metadata` is in scope already. (`assembly.bom` joined the scope's single ids 2026-12-20, with L5.)
  *(2026-12-18, read in upstream at `b01cd951`, the ledger's pin since #52.)* Four things to
  take as they stand there:
  - `parts.insert` takes no `size` when `at` or `picks` is given: the size is the one the first
    picked hole was made for. Its `grade` is the material the fastener is made in ("8.8", "A2",
    "Aluminium"), one of the family's own, saved as a part property. L4 ports this contract, and
    `grade` is a parameter of the fastener kinds.
  - `parts.hole_size` is a read that answers the size for a hole: the screw the hole is tapped
    for, from the tap-drill tables (ISO 2306), else the largest fastener that fits through.
    `partlib.fasten` uses this rule for a hole that no interface describes, and takes the thread
    from the interface where one does.
  - `solid.hole` has a typed contract that refuses unknown keys (`schema/hole.rs`, `057d00a805`),
    and its ISO 273 clearance table gained sizes (`48d0772cae`). K4 starts from both.
  - The parts gallery of upstream's UI (`crates/ui-egui/src/parts_gallery.rs`) is the template
    for the library browser of L1.
- **How a mechanism's motion is checked** *(decided 2026-12-18: the read is built, decision 37)*
  while joints stay out of this plan. A stock retract
  needs none: its entry gives a down and an up pose. Proposed for generic mechanisms: the mechanism
  as a constrained 2D sketch, solved at a series of angles with the sketch solver. Recommended:
  build it, as a read that drives one dimension of a sketch through a range and
  answers where the sketch stops solving (L6), and as nothing more. It fits because flap, slat
  and most retract mechanisms move in one plane, and the solver already follows a dragged linkage.
  Three limits. The positions that matter most, a retract's over-centre lock at either end, are
  where a linkage is singular and planegcs converges worst, so a sample that fails there needs a
  finer step before it counts as a finding. The read checks the linkage, not the parts: a wheel
  hitting its well is found by placing the entry in each pose and running `inspect.interference`.
  A gear that twists while it retracts moves in space and waits for joints. Upstream's
  `joint.drive` and `joint.sweep` do all of this with contact, and replace the read when
  `joint.*` is ported. Untested: L6 starts with a four-bar and an over-centre retract as fixtures.
- **Where the material for a tapping drill comes from.** A body has no material yet: upstream's
  `material.*` is in the ledger's scope and `not_started`, and no step of this plan ports it.
  Recommended: the mating step takes the material as a value, from a short table the fastener
  library holds (steel, aluminium, plywood, a printed plastic), and reads the body's material
  once `material.assign` is ported.
  The design property `material` (2026-12-17, `document.metadata.set`) is free text for the
  whole design and names no table row, so it is not read for this.
- **Where a user's own library is kept.** *(Decided 2026-12-18 as recommended, decision 38.)*
  Recommended: in the app's storage, as an unsigned user
  library that every design of that user can insert from, exported as an ordinary library zip. A
  script stays inside its project file ("Scripts"); a library entry is meant for several designs.
- **Whether a library adds interface types of its own** (the row of holes on a servo arm).
  Recommended: yes, as named values under `<library id>/<type>`, which any neighbour may read.
  Mating features are generated only for the types NuoCAD defines.
- **Whether a swap may go to another kind** (owner, 2026-12-18). A swap stays within a kind
  (decision 27), and screws are one kind for that reason (decision 36). The question returns
  where a library files what a user sees as interchangeable under two kinds: a hex nut and a lock
  nut, a plain and a spring washer, the servos of two makers. Recommended: not now. A library
  makes one kind of each family whose members replace each other, with what differs as a value
  of the record. If that proves too narrow, a kind names the kinds it may be swapped for, which
  must declare the same interfaces by name and type; nothing of this is built.

## What solidcraft has

| Upstream | What it does | Against this plan |
|---|---|---|
| `plugin.inspect`, `plugin.install`, `plugin.list`, `plugin.remove`, `plugin.run` | installs a plugin zip after a reviewed dry run, pinned by an approval hash over manifest and component; a run executes a native Wasm component as one undo step with declared effects, input schemas and a memory limit | the install and review flow and the manifest are worth following (E5, E6). A plugin run is a one-off edit: it owns no steps afterwards, brings no UI and stores no data of its own |
| `component.*`, `occurrence.*`, `joint.*`, `assembly.*` | components inside one design, each placed once or several times; an active component new features go into, in its frame; joints; a bill of materials; mass per occurrence | the vocabulary for C1, A1 and A2. Outside the ledger's scope until C1 |
| `component.insert_design`, `component.update_links` | a component linked to another design file, with a `configuration` row | the base for parts used in several designs (A3) |
| `file.insert_mesh`, `file.save_mesh`, `mesh.convert` | mesh bodies from .3mf, .stl, .obj, .ply, .glb and .gltf; export; a closed mesh rebuilt as a solid | M3 and M4. Upstream defaults the unit to mm and keeps "the millimetre mesh and not the unit"; decision 14 departs from both |
| `solid.loft`, `solid.mirror`, `sketch.spline.fit_point`, `sketch.spline.control_point` | loft through 2 to 50 sketch sections with optional rails; mirror; splines through 2 to 500 points | K1, K2 and S1. Upstream's loft has no choice between a ruled and a smooth skin, which Studio uses |
| `parameters.*`, `expr.evaluate` | named parameters with units and expressions in step values | P1 |
| `parts.library`, `parts.insert`, `parts.resize`, `parts.seats` | 21 built-in families of screws, nuts, washers, pins and bearings with their dimension tables; a part seated on a hole with a rigid joint; a size change that keeps it seated | the content and the commands of the fastener library (L4), the screw families as one kind (decision 36). Upstream has no library a third party fills, no interfaces and no kinds beyond these families |
| `solid.hole`, `solid.thread` | a clearance hole by ISO 273 with a counterbore for a named screw head; a tapped hole drilled with the tap maker's tabulated drill | K4. The steps mating features are made of (L2) |
| `assembly.bom`, `component.metadata`, `component.metadata.set` | a bill of materials grouped by part number, with purchased parts and mass; part number, description and revision on a component | L5 |
| `component.relink` | another source design for a linked component, keeping identities and placements | the nearest thing to a swap. It keeps the component's origin in place, not a chosen interface |
| `joint.origin` | a named frame on a component, kept on a face, a hole or an edge | an interface's frame; an interface becomes a joint origin when `joint.*` is ported |
| `library.inspect`, `library.export`, `library.apply` | a library of appearances and materials in a JSON file | not part libraries. The name is why NuoCAD's commands are `partlib.*` |

## Design

### An extension

```
extension.json     id, version (semver), the SDK range it needs, the commands it adds with their
                   schemas and effects (steps, reads, external commands), its UI entries, the
                   file extension it saves with, the part kinds of its library and the
                   libraries those use ("Part libraries")
builder.js         values in, NuoCAD steps out; the extension's reads (optional for a library
                   whose kinds are all made from designs)
ui.js              the extension's screens and widgets (optional)
assets/…           airfoil catalogues, icons
library/…          a library's records, and the designs and bodies its kinds are made from
signature.json     the key, and its signature over every file's SHA-256
```

The zip loader and an embedding app register the same thing: the manifest object and the two
modules. An embedding app passes them in code and needs no signature.

An extension's commands use three of the registry's four effect classes. A **step** (`mutating`)
has a value schema and is built by the builder. A **read** (`read-only`) answers from the
document without appending, for example a wing's area, aspect ratio and mean aerodynamic chord
from its step values. An **external command** (`external`) has schemas and no implementation: the
host runs it, as Studio runs its AeroSandbox analysis, through a handler it passes to its MCP
server. The runtime never runs one. How a handler reads the document and returns its result is
in `docs/plans/2026-11-22-mcp-library.md`, "What an embedding app needs" (added 2026-11-22 from
Studio's requirements).

### The builder

A builder is a pure function: the step's values and what the step refers to go in, a list of
NuoCAD steps comes out as data, each with a **local name** that is stable across runs
(`section-3`, `skin`). The same values give the same list. A builder may read named values and
measures of the steps its step refers to; it writes nothing.

What it may return, best first (decision 7):

1. native steps (sketches, lofts, extrudes, booleans);
2. one step holding a mesh.

Added 2026-12-01 for part libraries, built with L2 and L3; until then a builder returns NuoCAD's
own steps only and sees only the steps before its own:

- **A builder reads interface values** of any step its values refer to, wherever that step stands
  in the log, and measures only of steps before its own ("Open").
- **A builder may return a part of a library its extension says it uses:** an extension step of
  that library, owned like any generated step and owning its own steps in turn ("Part libraries",
  "An assembly entry").

### Extension steps in the log (schema 2)

- **The header gains `requires`:** the extensions the file uses, each with its id and the version
  that last wrote it.
- **An extension step is an `op` entry** whose command is the extension's and whose params are the
  step's values. It builds nothing itself. Its `decided` records the extension version and a hash
  of the steps it generated.
- **A generated step is an ordinary `op` entry with `owner`,** the extension step's id. Its own
  step id is derived from the owner's id and the local name, so a later step that refers to it
  keeps its reference when the extension step is amended.
- **An extension step that makes a part owns a component** (decision 24; "Whether an extension step
  gets a component of its own" above). Creating the step creates the component and its first
  occurrence in the active component, in the same unit; the generated steps carry that component.
  Deleting the step retracts the component with them. The extension never sees a placement: the
  user, or the embedding app through ordinary commands, places, copies and mirrors the occurrence.
- **A change to the values regenerates by difference:** the builder's new list is compared with
  the owned steps by local name. A changed step gets an `amend`, a new one an `op`, a vanished one
  a `retract`; an unchanged one writes nothing. The entries form one unit (see "Open").
- **Owned steps are locked.** An `amend` or `retract` of one is refused unless it comes with its
  owner's regeneration.
- **`release`, a new entry kind,** takes the owned steps of one extension step out of its hold
  (decision 6). Undo brings the hold back, as for every entry.
- **Opening never runs a builder.** Replay builds the generated steps as it builds any step, so a
  file opens the same with or without the extension and under any version of it. A builder runs
  when its step is created or amended, and, from L2 on, when an interface it read changes
  ("Part libraries", "What follows a part").
- **The loader** accepts an `op` whose command belongs to an extension in `requires`, loaded or
  not, and still refuses any other unknown command.

### Without the extension

The owned steps are shown as what they are, under a warning naming the extension and the version
in `requires`, inside the component the extension step owns. They stay locked, and the component
can still be placed, copied and mirrored: the design can be viewed, measured, exported and built upon. The
extension step's values cannot be changed. `release` is offered after a confirmation that says the
extension will not manage these steps again.

### Versions

Two ranges, both in the manifest:

- **File against extension.** The same major version reads the file. A file written by a newer
  minor version than the one installed is handled as "without the extension". A new major version
  reads an old file only through a migration the extension ships.
- **Extension against SDK.** The extension names the SDK range it needs; NuoCAD refuses to load it
  outside that range and says so.

A patch release may change what a builder generates. Since opening runs no builder, the change
shows on the next edit of the step, and the hash in `decided` tells the UI to say so.

### The step registry

`PilotCadOps` dispatches by hand to commands generated from upstream's registry. The registry
makes a command a value: id, value schema, effects, what it names (faces, edges, bodies), and
either a kernel implementation (NuoCAD's own commands and the ported ones) or a builder (an
extension's). It is the agent-interface plan's command registry (`CommandDef` in
`src/ops/registry.ts`, built in its stage 1): one registry, not two. An extension step is a
`CommandDef` whose `build` is the extension's builder (E3); an extension's reads and external
commands are `CommandDef`s too. `COMMAND_IDS` and the overlay's entries are derived from it. The
MCP tool list is not: since 2026-11-21 the MCP tools are generic (owner), so an agent reaches an
extension's commands through `execute`, `read` and the external tool, and finds them through
`list_commands` and `describe_command`, without further work. Those tools ask the runtime for the
commands, so a command registered in the host's worker reaches a server in another process
(`docs/plans/2026-11-22-mcp-library.md`, which also makes the tools a library a host picks from
and extends). An extension defines its commands with `defineCommand` and the schema builder,
which `nuocad/sdk` exports from E2 on. NuoCAD's first own commands (the point-list
loft K1, the mesh steps M2 and M3) are the first to diverge `canonicalId` from `upstreamId`, which
`docs/cad-api.md` §1 says adds a canonical id union to the generator.

### UI the SDK offers

| Surface | How | Why this way |
|---|---|---|
| A construction canvas of its own | NuoCAD hands the extension a page element and an API object; the extension draws with whatever it bundles | the extension's editor (an airfoil editor) owes NuoCAD's UI nothing |
| Widgets in the construction view | described as data (handles, arrows, dimensions, their limits); NuoCAD draws them and reports drags | an extension never touches NuoCAD's scene, so the scene can change |
| Context-menu entries, settings, parameter dialogs | declared in the manifest; dialogs are generated from the step's value schema, with an element of the extension's own as the exception | most dialogs need no code |

A drag of a widget previews through the builder without writing and lands as one unit on release,
as `docs/design.md` "Widget drags" has it for every step.

**Context-menu entries** (decision 34, added 2026-12-01). An entry in the manifest has a label,
what it applies to, and the action it triggers:

- **What it applies to:** a step of the extension's own (a wing), or a part or an assembly of one
  of its library's kinds. NuoCAD shows the entry when the selection is one: the step itself, its
  component or occurrence, or a body or a face it generated. An entry may also name a kind of
  another library its extension uses, so an aviation extension can offer an action on any servo.
- **The action** is a command of the extension, called with the selection (the step and, for a
  part, the occurrence's path), or one of the extension's screens opened with it. A step or an
  amend lands as one unit, as from anywhere else. A read shows its answer. A screen is a generated
  dialog or a canvas of the extension's own: a wing editor, or a library's selection screen that
  picks another record and ends in a swap ("Part libraries", "A swap").
- **The entry is only a way to reach a command.** What it triggers is in the registry, so an
  agent reaches the same action through `execute` or `read`, and nothing happens through a menu
  that the log does not show.
- **Without the extension** its entries are absent; NuoCAD's own entries for a locked step
  (`release`) stay.

### Embedding

The package gets three entries: the core (kernel adapter, sketch, ops, log, runtime; no DOM), the
SDK (types and the registration call), and the UI. E1 built them with a fourth, `nuocad/worker`
(`docs/library.md`). Agent-interface stage 4 adds two for MCP: `nuocad/mcp` (the tools, without
the MCP SDK) and `nuocad/mcp/server`, from which a host builds an MCP server of its own, with its
name, resources and handlers for its external commands (`docs/plans/2026-11-22-mcp-library.md`).
A host registers its extensions before the first document opens. Host and NuoCAD share one OCCT instance: two replicad versions would load
the 23 MB WASM twice.

So every package NuoCAD shares with an embedding app (Studio) has the same range in both
`package.json` files, at the newest release, and both lockfiles resolve the same
`replicad-opencascadejs`. When either repository moves a shared package, the other follows in its
next change, so host and NuoCAD keep loading one OCCT. The current list of shared packages and
their ranges is "Shared packages" in Studio's `docs/studio-on-nuocad-plan.md`; this plan does not
copy it.

An embedding app installs NuoCAD built and pinned to a version, and never compiles it (decision
22). A git dependency would make npm run NuoCAD's build in every install of the host, its
CI and its Electron build included, and that build needs bun and TypeScript 7. CI builds the
package from a version tag and attaches the tarball to that tag's GitHub release. A host installs
it by URL:

```
npm install https://github.com/ungerik/NuoCAD/releases/download/vX.Y.Z/nuocad-X.Y.Z.tgz
```

GitHub Packages follows if a registry is wanted. The tarball holds JavaScript, type declarations
and the worker, and runs under Node or a bundler without bun or TypeScript 7.

The shared packages (`replicad`, `replicad-opencascadejs`, `react`, `react-dom`,
`@react-three/fiber`, `three`, `@salusoft89/planegcs`) are `peerDependencies` of NuoCAD's package,
so the host's single copy is used and OCCT loads once. The two WASM files come with those peers.
The core takes their location as a parameter, as it does today, and the host's bundler emits them.
`@modelcontextprotocol/sdk` joins them as an optional peer of `nuocad/mcp/server` only, under the
same rule: a host that builds an MCP server from NuoCAD's keeps it at NuoCAD's range.

### Files of an embedding app

A project file is recognised by its content (a zip whose `manifest.json` names
`nuocad-project/…`), never by its name. An embedding app chooses the extension it saves with;
Studio's is `.wingwright`. Standalone NuoCAD opens such a file like any other and handles each
extension in `requires` as loaded, older, newer or missing.

### Scripts

A script is an extension with a builder and no screens, kept inside the project file, so the code
travels with the design. Its parameters are declared and its dialog generated. Opening a file does
not run its scripts: until the user allows them, the generated steps show the part. A script
exported as a zip is an ordinary extension.

### Mesh primitives

- **`MeshBody` and `MeshSurface` are one stored form** (every vertex once, triangles indexing
  them, vertex order fixed) and a kind that is computed: closed when every edge is shared by
  exactly two triangles with one orientation. The kind is checked again after every change.
- **Each command says which kinds it takes.** Display, placement, picking and export take both.
  Volume, mass and print output take a `MeshBody`. Fillet and booleans take exact bodies and
  refuse a mesh with an error value.
- **Import** (`file.insert_mesh`, widened): scale to mm by the unit given, weld vertices closer
  than the gap given, drop triangles that collapsed, make the orientation consistent, check. The
  result is a `MeshBody`, or a `MeshSurface` with its defects listed (open edges, edges shared by
  three triangles). Nothing is repaired silently.
- **Unit and gap are required inputs** recorded on the step. A file that states its unit (3MF,
  glTF) pre-fills the dialog and does not lock it. A call without a unit is refused. The dialog
  shows, for the values chosen, the bounding box and the number of open edges left.
  *(2026-12-20, decision 45: a call may leave the unit out for a 3MF or glTF file, which then takes the unit the file
  states; an STL, OBJ or PLY call without one is still refused.)*
- **The original file stays in the project as an asset** beside the welded mesh, so unit or gap
  can be amended and the import run again. An amend that renumbers vertices raises a conflict on
  every later step that names vertices. *(2026-12-20, decision 42: no welded mesh is stored beside the file; replay
  imports the file again with the unit and gap its step records.)*
- **`Tessellation`** is what `tessellate` returns, and the call takes its purpose: display
  (normals, edge lines, per-face ranges), print (closed, checked before it is written), and later
  analysis. From a mesh primitive it is the stored triangles, split along sharp edges for display;
  from exact surfaces it is generated for the purpose.
- **For the editing of decision 15:** one step per gesture, recording the vertices moved and by
  how much, as an asset when large. The stored form above is chosen so that this stays possible.

### Results and overlays

An analysis an extension runs (an aerodynamic one, in a process of its own) gives results that
build nothing: pressure over a wing, vortex and wake lines, a lift distribution, force arrows. They
are shown as overlays in the viewport only (decision 21).

- **A result is not a step.** It is stored in the project zip outside the log, under
  `results/<id>/…`, its large arrays as assets in the stored form M2 chooses. A small index entry
  describes it: its id, the extension that made it and that extension's version, a label, when it
  was made, and the hash of the inputs it was computed from (the values of the steps it read and
  the log revision). No step reads a result, so a result never changes what a design builds. A
  NuoCAD without V1 keeps `results/` as files it does not know and writes them back.
- **Stale, not deleted.** When the hash no longer matches the design, NuoCAD marks the result stale
  and still shows it on request. NuoCAD never recomputes a result; recomputing is the extension's
  job.
- **Three overlay kinds, drawn by NuoCAD:** a value over a mesh (a scalar per vertex or per
  triangle with its unit, a colour map and a range, with a legend); polylines (vortex lines,
  streamlines, a wake); arrows (forces, velocities). Each is placed in the frame of a step or of
  a component (C1), or of an occurrence once A1 exists, so it moves with the part. The mesh is the result's own (a
  solver's panel mesh), not NuoCAD's faces, so no mapping from result to geometry is needed.
  Later, not planned here: animation along polylines, slices, volumes.
- **The UI** lists the results of a design, each with its visibility, its opacity, the range of its
  colour map and the stale mark. Selecting a value shows it with its unit.
- **Without the extension** results and overlays show as they do with it. Only recomputing needs
  the extension.
- **The SDK** writes a result as data in one call, with the index entry and the arrays. An
  extension draws nothing itself, as with widgets.

### Components (C1)

- **A component is a scope inside one design,** as upstream has it: its own origin (axes and
  planes), steps, sketches, bodies and construction geometry, and child components. The design is
  the root component. The log stays one history; components group its entries, they do not split
  it.
- **Every step belongs to one component,** named on its `op` entry and left out for the root (see
  "How a step records its component"). A step's coordinates are in its component's frame, and its
  bodies and sketches belong to that component. Body names are unique within a component, as
  upstream's are.
- **The active component** is where new steps go, the root unless the user or a caller activates
  another (`component.activate`). Activating is session state and writes nothing. A command that
  takes a component names it; one that does not uses the active one and records it on the entry.
- **References inside a component stay `(stepId, index, role)`.** Step ids are unique across the
  design, so no path is needed while each component is placed once; references across placements
  need one and are A2.
- **Before A1, every component sits once at its parent's origin.** C1 delivers the tree, the
  scope and the browser; placing, copying and mirroring are A1. C1 is still useful on its own: an
  extension's part and the hand-made parts of a design are kept apart, listed, renamed and
  deleted as wholes.
- **Moving work between components** follows upstream: `component.move_features` keeps ids,
  names and timeline order; `component.from_bodies` makes one component per body. A move that
  would leave a reference pointing into a component it cannot see is refused with the steps it
  names.
- **Recorded sessions and old logs** read as all-root: an entry without a component belongs to the
  root, so C1 changes no golden file for a log that creates no component.

### Occurrences (A1)

Built 2026-12-20 at upstream `b01cd9515700` (`src/ops/occurrences.ts`, `src/geom/placement.ts`).

- **A component is a definition, built in its own frame; an occurrence places it.** An
  occurrence is `{component, parent, transform, grounded}`, its `transform` a rigid row-major 3×4
  in the parent's frame. Its id is the step id of the entry that placed it: the component's first
  placement is its `component.create` entry, every further one an `occurrence.copy` entry. Names
  follow upstream: `<component>:<n>`, numbered in log order, each the lowest number no earlier
  placement of the component holds.
- **Where a component shows** is every path of occurrences from the root down to it, the world
  matrix the product along the path (`componentInstances`). The app draws a body once per place,
  its mesh moved there by the runtime, so picking and hover need no change in the viewport; a
  component's sketches are drawn at its active placement, else its first. STL and 3MF export write
  every place. `component.properties` measures a component where its first placement puts it and
  the design with every placement; `occurrence.properties` measures one placement and gives where
  it sits.
- **Moves amend the placing entry** (decision 46), in upstream's two spaces: `local` is the
  parent's frame (`T' = M·T`), `world` the world's (`T' = inv(Wp)·M·Wp·T`). `to` and `to_matrix`
  place it outright; `matrix` must be rigid within `tolerance` and is orthonormalised. Refused:
  `capture: false` (Capture Position is not ported), `keep_joints` (no joints), `until_contact`
  (waits for a swept-volume check), length expressions (P1), and a mirror placement (it follows its
  source).
- **Grounding** defaults as upstream: the design's first part (the first `component.create` the
  log keeps) is grounded, every later one not, unless its entry says. A grounded placement refuses
  a move unless `move_grounded`.
- **Paste New** (`component.paste_new`) copies every live step of the component and the
  components inside it under new step ids, in one unit: references are remapped by id, the copied
  bodies get ` (n)` names, the component ` (copy)`. It is refused when the component holds an
  extension step that lies outside the copy, or a `component.move_bodies` or `.move_features` step
  (copying work moved across components waits for A2's references across components).
- **Mirror** (decision 45) records its result as data, resolved after every step so it follows:
  as instance an `occurrence.copy` with `mirror: {of, plane, axis, mid}`, its transform
  `T = inv(Wparent)·Rplane·Wsource·Rown`, where `Rown` reflects the part in its own mid-plane
  across `axis`; as opposite hand a `component.create` with the same `mirror` and one NuoCAD-own
  `component.mirror.body` step per body (`{source, axis, name}`), which reflects the body in its
  component's origin plane and waits for every step of the source's component. Every mirror
  follows its source: `follow: false` is refused.
- **Moving geometry between components** (`component.move_bodies`, `.move_features`) is refused
  when the two stand in different places or one is placed more than once: geometry is built in its
  component's frame, and moving it with its placement is not ported.
- **The active placement** (`component.activate` with `occurrence` or `path`) is session state,
  like the active component: the placement a sketch is drawn at and `in_place` works against.
  `component.list` gives it as `active_path`.
- **Checks see the world** (pre-landing review, owner's choice 2026-12-20: every placement, upstream's world state):
  `inspect.interference`, `.clearance` and `.gap` check each body once per place its component stands in, moved
  there, a further place named by its occurrence path, "Block (Bracket:2)" or "Shaft (Hinge:2/Pin:1)" (upstream
  `placed_name`, "Body1 (Occ:2)"); `a_part`/`b_part` give the placement path and `skip_within` is upstream's. A saved
  intended contact excuses only the first placements it names, a Combine every placement (upstream `Intents::why`). A
  requirement holds when it holds between every pair of placements of its two bodies within one copy of the part they
  share, and reports the worst pair (NuoCAD's own: requirements have no upstream).
- **Deleting a placed component** (second pre-landing review): a part made inside the deleted one but also placed
  outside it stays, with what it holds, and moves up to where the deleted one sat; only its placements inside go
  (upstream `component_removal.rs` `components_kept_by_outside_placements`).
- **Not in A1:** 3D points picked on a placement away from the design's origin reach commands in
  world coordinates (`TODOS.md`); joints, `occurrence.align`, `.drag`, `.enable`, `.bom_type` and
  `component.copy_bodies` stay `not_started`.

### STEP assemblies (after A1)

**Built 2026-12-20** on top of X1 and X2 (`CHANGELOG.md`, "Occurrences (A1)"). Upstream at `b01cd9515700`
(`crates/engine/src/cmd/file.rs`, `crates/io/src/lib.rs` `step_assembly_with_options`): an imported assembly's products
become nested components, a part placed several times one component with an occurrence per placement (`flatten: true`
keeps it flat); a design with components exports as an assembly, a product per component and a placement per
occurrence named `<component>:<n>` (`instance_suffix: false` drops the `:n`); `structure: products` writes a product
per body.

- **Export** (`file.export_step`, `ReplicadKernel.writeStepAssembly`): XCAF, a label per component holding its bodies
  in its own frame, written once however often it is placed, an `AddComponent` per occurrence with its transform and
  name. Listed `bodies` write flat, each body once per placement where it stands (named
  `<body> (<component>:<n>)` for every placement when the component stands in more than one place, as `file.save_mesh`
  names it). The reply says which `structure` it wrote. XCAF keeps an
  assembly's shape to its components, so a product with bodies and components holds its bodies as a part of its own
  name placed where it stands (upstream writes them into the assembly product).
- **Import** (`file.insert_step`, `src/ops/stepAssembly.ts`): the product tree read from the text (products, product
  definitions, NEXT_ASSEMBLY_USAGE_OCCURRENCE, the CONTEXT_DEPENDENT_SHAPE_REPRESENTATION's ITEM_DEFINED_TRANSFORMATION
  between two AXIS2_PLACEMENT_3D, the length unit), checked against OCCT's placed read (each body's `location`): a part's
  solids must come once per place the tree gives it, at those places. The builder then generates the import's own
  component, a `component.create` per part where the file first places it, an `occurrence.copy` per further placement,
  and the bodies once in their part's own frame (`file.import_body` `frame: part`: OCCT's location taken off).
  NuoCAD's own builders may now generate `component.create` and `occurrence.copy`, land a step in a component they made
  (`GeneratedStep.component`) and name a step they made as `$<local>`; an amend remakes a step whose component changes.
  A tree it cannot follow (MAPPED_ITEM placements, a transformation other than an ITEM_DEFINED_TRANSFORMATION, two
  length units, a tree that disagrees with OCCT's bodies) comes in flat with a warning saying why. A part placed once
  where its parent stands, with its parent's name and nothing in it, is its parent's own bodies, as XCAF writers
  (NuoCAD's included) write them, so NuoCAD's own export comes back as the components it was written from. `up: y`
  turns what stands in the import's own component. `body_index` imports flat.
- **Not built:** colours, `names` other than auto, the occurrences' names from the file (NuoCAD numbers them
  `<component>:<n>`), the rigid group upstream holds an import in until `component.unlock`, `matrix` and `tolerance`
  (below), MAPPED_ITEM placements.

What replicad-opencascadejs 1.2.1 binds (`node_modules/replicad-opencascadejs/dist/replicad_single.d.ts`):

- **Export: everything it needs.** `STEPCAFControl_Writer`, `XCAFDoc_DocumentTool`, `XCAFDoc_ShapeTool` (`NewShape`,
  `AddShape`, `AddComponent` with a `TopLoc_Location`, `SetShape`), `TDocStd_Document`, `TDF_Label`, `TDataStd_Name`,
  `TopLoc_Location` and `gp_Trsf`. Plan: one label per component holding its bodies, one `AddComponent` per
  occurrence with its transform, names from `TDataStd_Name`.
- **Import: no XCAF reader.** `STEPCAFControl_Reader` and `TopoDS_Iterator` are not bound, so the assembly tree can't
  be read through OCCT. Bound: `XSControl_Reader` (`TransferEntity`, `TransferOneRoot`, `Model`, `OneShape`),
  `StepData_StepModel` (`Entity`), `TopoDS_Shape` (`IsPartner`, `Location`, `Located`, `NbChildren`),
  `TopExp_Explorer`. Built: the product structure read from the file's text (above), each part's body taken from
  OCCT's placed read with its location taken off (`Located`), which keeps OCCT's reading of the solids and their face
  order; the review's finding that names were matched by position was fixed on X2's branch (names by entity). A
  rebuilt binding with `STEPCAFControl_Reader` would replace the text reading.
- **`file.insert_step`'s `matrix`** (owner, 2026-12-20, agreed with P1 (parameters and expressions)): refused until A1
  is on `main`; whichever of A1 and P1 lands second wires it as upstream has it (`file.rs` ~line 138): the placement
  of the new component's occurrence, stored as that occurrence's `transform`, whose translation entries (4, 8 and 12,
  one-based) may be numbers or length expressions, one naming a parameter followed when it changes.

**Placements and expressions (P1).** A placement is stored as upstream's flat row-major 3×4 `transform` on its
placing entry, so P1 lets the translation entries (indices 3, 7 and 11) hold expression text without changing the
log format; rotation entries stay numbers, as upstream's do. P1's `HAND_FIELDS` (`src/ops/exprFields.ts`), which
marks a hand-written command's expression fields by top-level key, then marks these entries by JSON Pointer
(`/transform/3`, `/transform/7`, `/transform/11` of `component.create` and `occurrence.copy`): any array of
translations needs that, and upstream's own `matrix` carries its expressions inside the matrix. `occurrence.move`
today folds the move into the numeric `transform`, so a move given by expressions would keep only their value.
Upstream keeps such a move's expressions per axis and moves the occurrence again when a parameter changes
(`expressed_point`, `follow_expressed_moves` in `component.rs`); with P1 that becomes an added key on the amend (the
move's `translate`/`origin` as typed), which old logs simply lack.

### Assemblies

- **An assembly is components placed in their parents:** each component is placed once or several
  times (occurrences), as upstream has it.
- **A reference across components** names the placement path with the entity:
  `(path, stepId, role)`. When the step is gone (retracted) the reference is a conflict, as any
  reference that stops resolving is today. Deleting the component keeps the steps others use
  (decision 63, "References across components (A2)" below).
- **Placement is rigid** (decision 45, which replaced decision 23's mirrored placement). A
  mirror is upstream's `component.mirror`: the same part placed again where its mirror image
  stands, or a new opposite-hand part. A hinge is a joint and comes later.
- **Every occurrence's resolved transform is in the log:** its placement in world coordinates
  after any reference across components is resolved, reflection included. A change that moves an
  occurrence, a change to the parent geometry it is attached to included, writes the new transform
  in the same unit as that change. A reader that folds the log without OCCT (an analysis export, a
  Python sidecar) sees where every component is. Recommended: the placement entry's `decided`,
  refreshed by an `amend` in the change's unit. Replay checks the stored transform against the one
  it resolves and raises a conflict when they disagree.
- **References across components (A2)** (decisions 61 to 63, 2026-12-20). C1 refused every
  reference from a step to a body, face, edge, corner or sketch of another component, about forty
  checks in `src/ops/cadops.ts` and `src/ops/replay.ts` whose messages named step A2; A2 lifts them
  as upstream has it at `b01cd951`. **Built 2026-12-20:** reads, writes, `component.move_features`
  and `component.delete` below, with `tests/cross-component.test.ts` and the recorded session
  `tests/sessions/cross-component`. **The frame mapping** (the frames below, the occurrence path and
  the captured frame) was left for A1, which landed (#80) without it; the owner chose on
  2026-12-20 to build it in A2's PR (#78) rather than refuse references into placed components
  meanwhile. Until it lands, a reference into a component placed away from its parent's origin
  reads the geometry where it was modelled. **The STEP case** below was built
  the same day, after X2 reached `main`. One thing stays refused: `canvas.frame_sketch` into an open sketch of another
  component, which would write that sketch's steps.
  - **Reads:** a sketch on another component's face, a projection of its edges, corners or
    sketches, an extrude or revolve of its sketch, an extent up to its face or corner, its body as
    a kept tool, a canvas anchored to its sketch, emboss and engrave from its sketch. The geometry
    is moved into the reading step's frame through both components' placements (upstream
    `profile_in_frame`, `ReadFrames` in `crates/doc/src/eval.rs`).
  - **Writes** (decision 62): a fillet, chamfer, hole, emboss, engrave, push or pull, combine or
    extrude that names a body of another component changes that body, which stays in its
    component. A join or cut that names no target still takes only its own component's bodies
    (upstream `apply_traced_with`), so placing parts side by side never merges them.
  - **The reference** stays `(stepId, index, role)` where the target component has one
    occurrence; a component placed more than once needs the occurrence path, `(path, stepId,
    role)` above: a list of occurrence ids from the root down, as upstream's `FaceAnchor.path`
    and `GeoRef::PlacedEdge.path`; an empty or absent path reads the first placement
    (`component_transform`). A combine refuses to consume a tool whose component is placed more
    than once, as upstream does, since that would take it from every placement. A reference written before the second placement has no path; it reads the first
    occurrence, and placing a component a second time asks nothing of the references into it
    [recommended, to settle with A1's occurrence ids].
  - **Frames, as upstream at `b01cd951`** (`crates/doc/src/assembly.rs` `component_transform`,
    `common_ancestor`, `component_transform_in`; `crates/doc/src/eval.rs`). `W(c)` is a
    component's world transform through its first placement and its parents' first placements
    (the root and a component placed nowhere: the identity). The first placement is upstream's
    `occurrence_of`: the component's first occurrence in the design's order (the log's), then that
    occurrence's parent's first, not the shallowest placement, so a later copy into the root never
    becomes the frame of a part made inside another; the common ancestor walks the same chain.
    Upstream's occurrences are document state, so a step reads the placements as they stand, not
    as they stood at its place in the history; in NuoCAD a component's first placement is its
    `component.create`, which always comes before its readers, so the two agree. Bodies stay in their component's own
    coordinates; what a step reads from another component is moved into the reading step's
    component. Each kind of read keeps upstream's rule:
    - **Live** (`profile_in_frame`, `state_in_frame`): `inv(W(reader)) · W(source)` at every
      replay, so the read follows both placements: every read the rules below do not record. That
      is every read by a step in the root but an extrude's To pick (a root bracket on a moved
      part's face moves with the part), a projection of another component's body geometry from
      any sketch (upstream `LinkPlacement`: `placement_relative` reads the author and source
      placements at every rebuild, project.rs 3087; its `seen` only matches the curves of a source
      that moved in the sketch plane, so they keep their ids, 3586 and 3668), and every read of a
      step that records no frame (one logged before frames were recorded).
    - **Frozen at the pick** (`FaceAnchor.placement`, `Link.sketch_placements`): a sketch on
      another component's face, and a projection of another component's sketch, made by a step of
      any component but the root (upstream `author != 0 && author != source`,
      `capture_face_anchor` in face_anchor.rs and `capture_link_sketch_placements` in project.rs
      63; a parent reading its child included), record the whole source-to-reader transform when
      made and keep it, so moving either part later leaves the sketch where it was in its own
      part; the face's own shape stays live. A plane of another component
      (`capture_sketch_plane_placement`) has no NuoCAD counterpart: NuoCAD's planes are a
      component's own.
    - **Pinned at the To pick** (`PickedPlacement`, `pin_picked_placements_in` in
      crates/engine/src/cmd/component.rs 2443): an extrude To another component's face or corner
      records that component's placement relative to the extrude's own, a step in the root
      included (upstream has no root exception), and reads the face through it. Upstream pins
      every other component with bodies; NuoCAD pins the To object's, the only one the pick reads.
      NuoCAD has no From Object.
    - **The reader's frame captured** (`Feature::profile_frame`, `ReadFrames`): an extrude or
      surface extrude of another component's sketch, made below the lowest component holding both
      (upstream `cross_component_profile_frame_for`: not by that ancestor itself), records its own
      component's transform relative to the ancestor when made, and again when an amend changes
      its sketch; replay uses `inv(captured) · live source-in-ancestor`, so the body follows the
      sketch's component and not its own. Where the step's sources (its sketch and its To object)
      have different ancestors, each is read live. NuoCAD has no revolve or sweep that builds a
      body.
    - **Recorded** (`src/ops/frames.ts`): the step's `decided` holds each frame as a placement of
      12 numbers (row-major 3×4): `placement` on a sketch.create on a face, `placements` on a
      projection or a constraint on model geometry (by the reference's place in `refs`, null for a
      reference read live; left out when every one is), `to_placement` on an extrude's To face or
      corner, `profile_frame` on an extrude or surface extrude of another component's sketch. An
      amend keeps them unless it picks again (a sketch.create sending `plane`, a new `to` or
      `refs`, a new `sketch` for `profile_frame`), which records the placements as they stand
      then; a step without one reads live.
    - **Writes:** the tool a step makes (a cut, join, hole, emboss or engrave) and a combine's
      tool bodies are moved into each target body's component (`ToolFrames::install`,
      `inv(W(target)) · W(tool)`), live; a hole at sketch points and an emboss with no face build
      their tool in the sketch's component. A fillet's edges are its body's own, untransformed.
    - **A placement named by its path** (`FaceAnchor.path`, `LinkPlacement.source`,
      `EmbossFace::component_frame` over `placement_frame`, document.rs 1119 and 1141): a
      reference into a part placed more than once may name the placement it reads by `path`, the
      occurrence ids from the design down, beside the reference as upstream's agent params put it:
      a sketch plane's `{face: {step, role}, path}` (sketch.create, canvas.insert) and a
      projection's `{edge|face|vertex|body: …, path}` or `{sketch, curve|point, path}`
      (sketch.project, .intersect, .include_3d). Without one the reference reads the first
      placement. The read and a frozen frame use that placement's world transform; a path that
      names no placement of the reference's part is refused with BadParams naming it (upstream's
      "the placement no longer exists", "belongs to another component"), and a replay whose path
      no longer names one fails the step. As upstream's default (`strict_occurrence_references`
      off), a path into the reader's own part reads it as an ordinary reference. Upstream takes
      the reader's own placement from the activated occurrence (`author_path`); NuoCAD reads from
      the reader's first placement and has no `author_path` (TODOS.md). An extrude's To object has
      no path, as upstream's `PickedPlacement` has none; a constraint's model operand has none.
    - **Mirrored placements** (`follow_mirrors`, component_mirror.rs 247): upstream re-places a
      mirrored occurrence after an evaluation and evaluates again while one moved, up to one more
      time than there are mirrors. NuoCAD replays again with each mirrored placement where the
      pass before resolved it, when a step of the pass read across components and a mirrored
      placement moved, so a read of a mirrored part after its mirror sees where the mirror puts it.
    - **Combine** (eval.rs 34879): a combine that consumes a tool of another part placed more than
      once is refused with upstream's reason ("`<tool>` is placed more than once, and combining it
      would remove all of its placements: keep the tools"); `keep_tools` makes it.
    - **Picks by a point** (an extrude's or a hole's To point): a body of another component is
      picked where its placement puts it, the point taken from the world into that component's
      frame; a body of the reading step's own component is picked by the point as it is.
    - The memo keys of steps that read across components include the transforms (upstream
      `hash_placement` on a quantised grid), so a move rebuilds what depends on it.
  - **A feature's own frame:** upstream captures the frame of the reading step's component when
    the step is made (`Feature::profile_frame`), so a body built from a sketch of another
    component moves with its own component when the other is moved. A2 takes that rule with the
    resolved transforms below.
  - **`component.move_features`** no longer refuses a move that splits a reference across
    components: step ids, and so references, survive the move. It still refuses moving a join,
    cut, emboss, engrave or hole away from the bodies it works on when it does not name them,
    since such a step takes only its own component's bodies.
  - **`component.delete`** (decision 63): the delete keeps every step of the deleted tree that a
    live step outside it uses, directly or through other kept steps (a STEP body's `file.insert_step`
    with its `file.import_body`), and deletes the rest from the whole history as C1 does. The
    count is taken again on every replay, so retracting the last user lets the next replay delete
    the kept steps too, and so does deleting the last user's component: a later delete counts what
    earlier ones kept again with its own tree. Kept steps keep their component and run where they stand; at the delete
    the component, its bodies and sketches leave the design as in C1. The result carries a
    warning naming each component that uses a kept step and the kept steps. C1's two refusals
    (a body moved out of the tree, a body outside consumed by a step inside) become kept steps by
    the same rule. A step that shaped a used body before its outside reader is kept; one made
    after the last read is deleted, since nothing outside saw it (a slot cut into the motor after
    the bracket was sketched on it goes, one before stays). An owner step (an import's
    `file.insert_step`, an extension step) whose generated steps all lie in the tree goes or stays
    with all of them, so an import is never half deleted; where an owner also generated steps
    outside the tree, the delete is refused. A kept owner can be amended through the history, but
    an amend that would add a generated step is refused, since the new step would land outside
    every component. Undoing the delete restores everything. Retracting a
    step another component uses is unchanged: its users become orphan conflicts.
  - **The STEP case** (built 2026-12-20): a bracket modelled in the root on an imported motor's
    top face `f6`, the motor's edge `f1|f2` filleted from the root, and the import amended: an
    amend that keeps the file (`up`, `name`) moves the bracket with the motor; one to a longer
    motor's file asks for the face and edge again (X2's per-file `sources`, owner decision
    2026-12-20), and once they are picked the bracket stands on the new top. Deleting the motor's
    component keeps the import whole while the bracket uses it, and deletes it with the component
    otherwise; the app's Delete on an import's component sends `component.delete` instead of
    retracting the import. `tests/step-cross-component.test.ts` and the session
    `tests/sessions/step-cross-component`; the STEP tests and sessions no longer activate the
    import's component first.
- **A design linked into another** (`component.insert_design`) is how one part kept in a file of
  its own is used in several designs; a part from a library is not a link ("Part libraries").
  With parameters (P1) the link carries values for the linked design's parameters, which is how
  one landing-gear design gives every aircraft its own leg length. A linked design is replayed
  with those values and written to nothing.

### Parameters

`parameters.*` and `expr.evaluate` are milestone 3 and stay there. Two additions serve this plan:
an extension step's values may be expressions, and a replay may take parameter values from outside
(a link, a preview) without writing an entry.

### Part libraries

Added 2026-12-01 (decisions 25 to 33). A part library is an extension and an inserted part is an
extension step. "Extension steps in the log", "Without the extension", "Versions" and "The step
registry" hold for libraries as they stand; this section says what is added.

#### A library

- **A library is an extension with part kinds.** It comes as the same zip, under the same version
  rules and signature (E5, E6), or registered in code by an embedding app. Its id is the
  extension's (`studio.wingwright.parts`, `nuocad.fasteners`).
- **A kind** has a name, a sort (part or assembly), its parameters as a schema from the schema
  builder, the interfaces it declares, and one of three sources for its body:
  1. a design with parameters in `library/`, which NuoCAD's own builder turns into steps, with no
     code in the library (L3);
  2. a builder of the library's;
  3. none: each record brings a body file.
- **A record** is one part: a row of values for its kind's parameters, as data in `library/`,
  under an id that stays the same across versions of the library. It holds the dimensions the
  body and the interfaces are made from and the values that build nothing: mass, a motor's speed
  constant, a part number, a supplier, where the dimensions come from. A record may bring a STEP
  or mesh body, which is shown and measured in place of the generated one; the interfaces still
  come from the dimensions. A new record is a new part without code. Records are checked against
  their kind's schema when the library loads.
- **A parameter a record leaves open** is set for each insertion. A kind with every dimension open
  and one record of defaults is decision 32's generic mechanism.
- **What a library needs that an extension does not have:** an extension must bring a command with
  code today. A library whose kinds are all made from designs or body files brings no
  `builder.js` and gets no builder worker; NuoCAD's builder makes its steps.
- **NuoCAD's general libraries are libraries like any other,** shipped with the app and offered to
  an embedding app with the package. The fastener library is the first (L4). `docs/design.md`,
  premise 12, holds: standard parts are generated from the tables of their standards, not
  downloaded.

#### An inserted part

- **Inserting a part is one extension step,** whose command is the kind's, `<library id>/<kind>`.
  Its values are the record, copied whole with the library's version; the open parameters; the
  name of the fixed interface and where that interface is. Its parent is the component its entry
  names, as for any step (C1). The steps it owns are the component, its bodies, its interfaces
  and its occurrence.
- **A kind's command is `component: "own"`** ("Whether an extension step gets a component of its
  own"). The library's builder works in the component's frame and never sees a placement, as any
  extension's: NuoCAD, not the library, turns the place of the fixed interface into the placement
  of the occurrence.
- **The record is in the file,** as the step's values, and a record's body file is an asset of
  the project. A design opens and builds without the library, and a reader that folds the log
  without the kernel finds every part's mass and dimensions.
- **A part is placed by its fixed interface.** The placement says where that interface's frame
  is, rigidly in the parent or on a reference across components (A2), and the component's origin
  follows from it. A kind names the interface fixed by default; whoever places the part may name
  another. NuoCAD attaches no meaning to the choice (decision 28).
- **A second placement of the same part** is a second occurrence of its component, not a second
  copy of its steps: forty screws are one component. Each occurrence is placed by the fixed
  interface, and a swap keeps every one of them in place.
- **Browsing** is two reads, `partlib.kinds` and `partlib.records`. The second filters by a kind's
  parameters (a range of a number, a text) and answers a page at a time. The browser in the UI and
  its filter fields are generated from the kind's schema, as dialogs are ("UI the SDK offers").
  A library may bring a selection screen of its own and offer it from the context menu of a placed
  part ("UI the SDK offers", "Context-menu entries"; E7).
- **A browser opened from a placed part starts from that part** (owner, 2026-12-18): its filters
  are set to the part's values (for an M6×20 socket head screw: thread M6, length 20, head
  socket), and the part's record is the one selected. Changing one filter shows the parts that
  differ in that value alone, and choosing one is a swap. This holds for the generated browser
  (L1) and for a library's own screen, which is opened with the part's record and values (E7).

#### Interfaces

- **An interface is a named frame with typed values,** in its component's coordinates. NuoCAD
  defines the types general mechanical engineering needs: `face` (a mating plane), `axis` (a shaft
  or a bore, with diameter and length), `bolt_pattern` (the holes, each with its position, its
  thread or its clearance diameter, its depth, and whether the part carries the thread or passes
  the screw), `seat` (a screw's axis and the face its head sits on) and `envelope` (the space a
  part needs: a box, a cylinder or an extruded outline, with the gap around it).
- **An interface is declared by a step,** `partlib.interface`, of NuoCAD's own. Its frame is given
  as values, which may be expressions of the component's parameters, or taken by reference from a
  face, a circle or an axis. A kind made from a design carries its interfaces as such steps, a
  builder returns them, and a user declares them on a design of their own the same way.
- **A library kind's interfaces are given as values,** so they are known without the kernel, to a
  builder and to a reader that folds the log. An interface taken by reference resolves at replay
  and records its frame in `decided`, checked as an occurrence's stored transform is
  ("Assemblies").
- **An interface value is named `(path, interface, value)`,** beside `(path, stepId, role)` for an
  entity. It may be used in an expression (P1) and read by a builder ("The builder"). In world
  coordinates it is the occurrence's resolved transform applied to the frame, both in the log.
- **Interfaces are an entity kind of NuoCAD's own:** `get_state` lists them with their component,
  and a change report says which moved or changed.

#### What follows a part

Three things read a part's interfaces, and each follows when an interface moves or changes:

- **An expression in a step's values** is evaluated again at replay, as every expression is. A
  pushrod's length is the distance from a hole of a servo arm to a control horn's pin.
- **Mating features and chosen fasteners** (below) are regenerated by difference.
- **An extension step whose values name the part** has its builder run again and its difference
  written. A value's schema marks it as naming a part, so NuoCAD knows who reads whom without
  running anything.

All of it lands in the unit of the change that caused it and undoes with it. A cycle of reads is
refused and the steps in it are named. A change that a dependent cannot follow, because its
extension is missing, is refused and names the extension; a stale pocket is never left behind.

A step may still refer to a face or an edge of a library part, `(path, stepId, role)`. After a
swap such a reference resolves or is a conflict, as any reference. What is joined through an
interface survives every swap.

#### A swap

- **A swap is an amend of the part's step** to another record of the same kind. The placement of
  the fixed interface is not touched, so that interface stays where it is in space, the
  component's origin moves, and the occurrence's new resolved transform is written in the same
  unit (A2). "What follows a part" then runs. One unit, one undo.
- **Naming another interface as fixed** is an amend that rewrites the placement so that nothing
  moves.
- **A record that differs from the installed library's record of the same id** is said in the UI,
  with an offer to update, which is a swap to it. Opening a design reads no library and updates
  nothing.

#### Mating features and fasteners

- **`partlib.mate`** is a step that names an interface and the bodies to cut. It owns one
  `solid.hole` step for each hole of the interface (K4): a clearance hole by ISO 273 where the
  part carries the thread, with a counterbore for the screw's head when asked; a tapped hole, or
  a pilot hole chosen by the material, where the part passes the screw. Each hole is positioned
  by the interface, so it follows a move at replay, and a swap that changes the pattern
  regenerates the holes by difference.
- **`partlib.fasten`** chooses the fasteners for a mated interface from a fastener library,
  NuoCAD's unless another is named: the family asked for, the thread of the pattern, and the
  shortest standard length that covers the grip, measured through the bodies cut, plus the thread
  engagement the interface gives. It inserts them as parts, seated by their `seat` on each hole.
  The length needs a measure, so the step records its choice in `decided` and replay applies it;
  a grip that no longer fits the recorded length is a conflict, not a silent change of screw.
- **The bill of materials** is upstream's `assembly.bom` (L5). A record's part number and
  description become its component's metadata, and a stock part counts as purchased.
  *(2026-12-20.)* Upstream's part properties need components, not part records, so L5 was built after C1
  (components) without L1 (the library format): `component.metadata`, `component.metadata.set` and `assembly.bom`, with
  one placement per component until A1 (occurrences; since A1 a part counts once per placement, as upstream's), no
  mass until bodies have materials, and no item numbers (`CHANGELOG.md`, the ledger rows' notes). Filling a component's properties from a record waits for L1.

#### An assembly entry

- **An assembly is a kind of the sort assembly,** made from a design with several components or
  from a builder. Outward it has what a part has: parameters, interfaces, one interface fixed. It
  is inserted, placed and swapped as a part is (decision 31).
- **A slot is a parameter whose value is a record of a named kind** (`<library id>/<kind>`), with
  a default the entry brings along. The part in a slot is a step of its own library, owned by the
  assembly's step and owning its own steps ("The builder"), placed inside the assembly by its
  fixed interface.
- **Changing the part in a slot** is an amend of that value: a swap of the inner part, after which
  the custom parts follow.
- **A custom part** is a component of the entry's design whose values are expressions of the
  entry's parameters and of the interfaces of the parts in its slots.
- **An interface of the assembly may be an inner part's,** passed outward: a propulsion unit's
  propeller face is the propeller face of whichever motor is in its slot.
- **A pose** is a named set of placements for the assembly's components (a retract's `down` and
  `up`), given by the entry. One pose is shown at a time and each can be measured and checked for
  interference. A pose is not motion ("Open", "How a mechanism's motion is checked").
- **An entry says which libraries it uses,** with version ranges, in the manifest. Its design may
  also hold steps of an extension it uses in the same way.
- **A user's own entry** (decision 33) is saved by `partlib.save_entry`: a component, or a whole
  design, with its parameters, the interfaces declared on it and the library parts in it marked
  as slots, becomes a kind with one record in the user's library ("Open", "Where a user's own
  library is kept").

#### Without the library

"Without the extension" holds for each library on its own. Its parts are shown, built, measured
and counted in the bill of materials from what the file holds, under a warning that names the
library. They are locked: no swap and no change of an open parameter. An assembly whose own
library is installed stays editable when the library of one slot is missing; that slot is locked.
After `release` the components are ordinary NuoCAD components. Their interfaces stay, since
`partlib.interface` is NuoCAD's own step, so mating features and expressions that read them go on
working.

#### For an agent

No new tool is needed ("The step registry"). An agent browses with `partlib.kinds` and
`partlib.records` through `read`, reads a kind's values with `describe_command`, inserts with
`execute` of the kind's command, swaps with `amend`, and calls `partlib.mate` and
`partlib.fasten` through `execute`. The change report of a swap lists the values changed
(`changed.values`), the interfaces that changed and the steps that followed.

### The point-list loft

A NuoCAD-own command beside upstream's `solid.loft`: sections given as a plane and a closed list
of outline points each, or a single point as an apex at either end; a skin that is ruled or
smooth. The kernel draws a closed interpolated curve through each list and lofts through them,
which is what Studio's `src/cad/build/recipes.ts` does with replicad today. It names the faces
`start`, `end` and `skin`; finer names for a wing's skin are decided with K1.

### Exports written to files (M4's MCP host, Also save as)

*Built 2026-12-20 (`CHANGELOG.md`), from decisions 39 to 41.*

NuoCAD's core writes no files: every export is a read that returns the file. Two places now write one.

- **A host's `file` tool** writes an export to a `path`. `nodeFileHandlers` (`src/mcp/files.ts`, which `nuocad-mcp`
  serves) holds a handler for `file.save_mesh`, `sketch.export_dxf` and `file.export_step` (a `.step` or `.stp` file);
  `nuocadTools` lets the file tool take a read-only command with such a handler, keeping the tool
  annotations true (`read` stays read-only, `file` is destructive). The read runs without the path; its file is written
  inside the server's root, replacing one there by one rename (upstream's `file.export`). The extension picks the format
  when none is given and must agree with one that is; the solid's (a STEP file's product's) name defaults to the file stem. The design's own file
  and a folder are refused. The export record (naming the path from the root) goes into the open project and reaches
  the disk at the next `file.save`, as the app's do. `read` with a path is refused, naming the file tool (`src/ops/exportPath.ts`).
- **Also save as** (`also_export`, a design property and a `file.save` param) writes `part.stl`, `part.3mf` or
  `part.step` beside `part.nuocad` at every save (`src/project/alsoExport.ts`): each made by its export read with
  default options at the revision the save wrote, a failure reported and never the save's, none for a design without a
  body. The MCP server stages each file beside its name and renames it over once the design is written (never over the
  open design's own file), and runs `file.save` calls one after another, so the later design is the one left on disk.
  The app's Save writes the design file, then the files in the folder File > Choose Folder for Also Save As… granted
  (`src/ui/alsoExport.ts`), then the design file again with the records of the files written. A Save that a later
  Save, or another design's Open, overtook writes nothing more, and none are written during a replay, which shows
  another design. Design Properties has upstream's three checkboxes.

STEP joined both once the STEP export (X1) was on `main`, the same day. Left: upstream's check that an Also save as
file never replaces a file the design links (NuoCAD has no linked files until A3); an agent's own `proceed` for Also
save as (upstream has none).

### Design properties in exports: candidates beyond upstream (for the owner's decision)

*Written 2026-12-17 with the port of upstream's design properties (`CHANGELOG.md`). The table below was the proposal; the
decisions after it say what was built.*

*Decided (owner, 2026-12-20), with L5 (the bill of materials):*

- **STEP product data: add, as NuoCAD's own.** Upstream's STEP export does not carry it after all (read at `b01cd951`:
  `crates/kernel-solidcore/src/step_out.rs` writes each product's name and the header's author, organization and
  description, no part number, description or revision on a product). NuoCAD writes PRODUCT.id (part number),
  PRODUCT.name (the component's name, or the design's project), PRODUCT.description and
  PRODUCT_DEFINITION_FORMATION.id (revision), for the design and each component, and reads them back on STEP import
  into the imported component's part properties. replicad-opencascadejs 1.2.1 binds `STEPCAFControl_Writer` and
  `XCAFDoc_ShapeTool` but no StepBasic product classes and no `STEPCAFControl_Reader`, so the fields are written and read
  in the STEP text. **Built** 2026-12-20 on top of X1 and X2 (`CHANGELOG.md`): the export writes the design's properties,
  or one component's when every body exported is in it, and the header's time stamp; the import gives its component the
  file's top product's part number (PRODUCT.id unless it repeats the name), description and revision. With A1
  (occurrences), an assembly's export gives each component's product its part properties and the root product the
  design's.
- **CreationDate and ModificationDate: add.** The 3MF writes them as `YYYY-MM-DD`; a STEP header's time stamp is the full
  UTC time of the head's last entry (`2026-12-20T09:48:18Z`). **Built** for 3MF 2026-12-20: the UTC dates of the log's
  first entry and of the entry the head is on (an undo moves the ModificationDate back).
- **3MF `partnumber`: add, now that C1 (components) is built.** Each `<object>` (one per body) carries its body's
  component's part number, else the design's. **Built** 2026-12-20.

NuoCAD now has upstream's nine design properties (project, part number, revision, author, organization,
description, material, finish, license: free text set with `document.metadata.set` or File › Design
Properties…). A 3MF export writes four of them as upstream does: `Title` (project), `Designer` (author),
`Description` and `LicenseTerms` (license). STL has no place for any. What else is worth carrying was checked against
what readers actually do with it:

- **3MF Core 1.4** names nine metadata entries: Title, Designer, Description, Copyright, LicenseTerms, Rating,
  CreationDate, ModificationDate and Application. It mandates no date format (its example is `YYYY-MM-DD`). Any other
  name needs a namespace prefix. Objects and build items also have a native `partnumber` attribute.
- **Slicers:**
  - PrusaSlicer 2.9 drops Title, Designer and Description on import; its development branch keeps them.
  - Bambu Studio and OrcaSlicer (read in their source, `bbs_3mf.cpp`, `Project.cpp` and `resources/web/model/model.js`,
    2026-12-17) show the title, the description and an author in their Project tab, and neither a copyright nor a
    licence text:
    - `Copyright` is not text to them: they parse it as MakerWorld's JSON, a list of `{"author": …}` objects, and show
      the last author's name. Anything else fails the parse quietly, and the tab shows `Designer` instead.
    - The licence comes from an unprefixed `License`, not `LicenseTerms`. It is shown only as a Creative Commons badge,
      and only when it is exactly one of `CC0`, `BY`, `BY-SA`, `BY-ND`, `BY-NC`, `BY-NC-SA` or `BY-NC-ND`; any other
      value shows nothing.
  - Cura keeps the metadata but shows none of it.
  - No slicer reads a material written as text, and none reads `partnumber`.
- **STEP AP242** has a header and product data:
  - The header's FILE_NAME holds author, organization, time stamp, originating system and authorization.
  - The part number is PRODUCT.id; the project is PRODUCT.name; the description is PRODUCT.description; the revision
    is PRODUCT_DEFINITION_FORMATION.id.
  - Finish goes into user-defined attributes.
  - OCCT reads the product's id, name and description back, but not the revision.
  - NuoCAD's STEP export (step X1, 2026-12-20) writes the header as upstream's does: author, organization and
    description. Upstream's writes no part number, project or revision into the product either (its `product_header`,
    `crates/kernel-solidcore/src/step_out.rs` at `b01cd951`), so that mapping is NuoCAD's to add.
- **Design intent and provenance** have no CAD standard. Open-hardware manifests (OKH, OSHWA) add an SPDX licence id,
  a version, the function, a readiness level and separate licences for hardware, software and documentation.

Each candidate, with where it would show, what it costs (S: about one session of agent work, M: a few sessions) and a
recommendation:

| Candidate | What it is | Where it would show | Cost | Recommendation |
|---|---|---|---|---|
| **Copyright** | a tenth text property, `copyright` ("© 2026 Acme GmbH"), written as 3MF `Copyright` | the 3MF's metadata; a future STEP header's `authorization`. No slicer shows it: Bambu Studio and OrcaSlicer read `Copyright` as a JSON list of authors, and plain text fails their parse quietly | S: one key, one dialog row, one 3MF line, tests. A NuoCAD key upstream does not have | **Don't** (owner, 2026-12-17): the license property holds the licence text, and that text carries the copyright notice ("© 2026 Acme GmbH. Licensed under CC-BY-4.0") |
| **CreationDate, ModificationDate** | the dates of the log's first entry and of the head's last entry (each entry already has an `at` time), as `YYYY-MM-DD`; no new property | the 3MF's metadata; a future STEP header's time stamp | S. The same revision still gives the same bytes, because the date comes from the log and not the clock; an undo changes the ModificationDate | **Add.** It costs no user input and tells a print farm which file is newer. **Decided and built** 2026-12-20 (decisions above) |
| **3MF `partnumber`** | the part number written on each `<object>` | a 3MF's objects, for MES and ERP tools; no slicer reads it | S to write, but it is wrong today: a 3MF holds one object per body, and the part number is the design's. With components (step C1, components inside one design) each component has its own part number (upstream's `component.metadata.set`) | **Wait for C1**, then write each component's part number on its object. **Decided and built** 2026-12-20 (decisions above) |
| **A Bambu-style `License`** | the license written a second time under the unprefixed name `License`, which Bambu Studio and OrcaSlicer read | those slicers' Project tab, as a Creative Commons badge, for seven exact codes only | S, but 3MF Core requires a namespace prefix on names it does not define, so a strict reader may refuse the file | **Don't.** It breaks the spec for two slicers. Better to ask Bambu to read `LicenseTerms` |
| **SPDX licence ids** | the License field suggests SPDX ids (`CC-BY-4.0`, `CERN-OHL-S-2.0`, `MIT`) the way Finish suggests common finishes; free text stays allowed and nothing is checked | the dialog only; the text exported is whatever is typed | S: one list and one test | **Add.** It makes the licence machine-readable without refusing anything. Upstream's dialog has no such list, so it is a small UI deviation |
| **Keywords** | a list of tags | nowhere: no standard 3MF name, no slicer reads one | S | **Don't**, until a reader exists. Other tools' data under a reverse-DNS key already holds tags if a workflow needs them |
| **Rating** | 3MF's content rating | in no slicer | S | **Don't** |
| **STEP product data** | the mapping above: part number, project, description, revision, author, organization | a STEP file's header and product, read by every CAD system's PDM import | S. The header half (author, organization, description) came with step X1 as upstream's; upstream writes no part number, project or revision into the product, so that half is a NuoCAD addition: the product's id, name and description and the formation's id, which OCCT's writer sets through its XCAF document | **Add the product half**, after X1 (owner to decide): a PDM import then files the part by its number. **Decided and built** 2026-12-20 (decisions above) |
| **Revision trace in the 3MF** | the design's log revision and the SHA-256 of its log, under a NuoCAD namespace (`nuocad:revision`) | a 3MF found later points back to the exact design state, even without the `.nuocad` file at hand | S. The evidence record (`evidence.jsonl`) already links an exported file's hash to its revision, but only inside the `.nuocad` file. The trace reveals the revision number to whoever gets the file | **Optional.** Worth it if exported files travel without their design (print farms, customers); otherwise the evidence record is enough |
| **Requirements, design intent, AI provenance** | free text on why the part is as it is, or which agent made which step | nowhere outside NuoCAD | M | **Don't make them properties.** Each log entry already records its intent, and exports record their evidence. A property would be a second, unchecked copy. If agents need requirements, model them as data an agent can check against (the results of step V1, stored results and overlays), not as text |
| **Mass and density** | density beside the material, so mass can be computed | an inspector, a BOM | M: a material library and units | **Don't make them properties.** Material is text that names, not weighs. Mass belongs to a material library and to upstream's mass per occurrence (after A1, a component placed several times) |

The owner decides which rows to build. Recommended for a first round: the two dates and the SPDX suggestions, about
one S each. The copyright notice goes into the license property's text (owner, 2026-12-17), which takes text of
any length, a whole licence text included (upstream stops every property at 4096 bytes; NuoCAD dropped that limit, and
only the 256 KiB of all the properties together bounds it). `partnumber` follows C1, and the STEP mapping follows
the STEP export.

## Steps

Each step lands with its tests and, where it adds or changes a command, a recorded session
(`tests/sessions/`). Sizes are relative agent effort. "Milestone" is the porting guide's roadmap
(§16): 1 is the sketcher, 2 solids, 3 parameters and the timeline, 4 files. K1 to K4 are units of
milestone 2 and P1 is milestone 3; decision 17 keeps them in that order.

| Step | What | Waits for | Size |
|---|---|---|---|
| **S1** | Spline curves in the sketcher: `sketch.spline.fit_point`, `sketch.spline.control_point`, in the model, the solver, the profile finder and the kernel's profile segments. **Done** 2026-11-18: the solver holds a spline's points, not a fit spline's curve (planegcs has no natural cubic) | nothing | M |
| **K1** | Loft: the kernel operation with a ruled or smooth skin and apex ends, upstream's `solid.loft`, and the point-list loft | milestone 1 | M |
| **K2** | `solid.mirror` | milestone 1 | S |
| **K3** | `solid.revolve`, `solid.combine` (join, cut, intersect), with roles for the edges a combine makes. The combine is **done** 2026-12-13 (#45), with `solid.extrude`'s join, cut and intersect; `solid.revolve` is open | milestone 1 | M |
| **K4** | `solid.hole`: simple, counterbore and countersink; a clearance hole by ISO 273 with a counterbore for a named screw head; a tapped hole with the tap maker's tabulated drill, its thread listed and not modelled — **built 2026-12-18** (`reconciled` at `b01cd951`; simple/drilled/counterbore/countersink, ISO 273 M1.6–M64 + ISO 4762/7380-1/10642 heads, cosmetic tapped threads, sketch-point placement, Hole dialog & toolbar, oracle cases 18 & 57 + 55 analytic) | milestone 1 | M |
| **E1** | Packaging: the three entries, real dependency declarations, a build that emits, a version, and a published built package (JavaScript, type declarations and the worker; the WASM files come from the peer packages) that an npm project installs without bun or TypeScript 7. **Done** 2026-11-22 (`docs/library.md`): the worker is a fourth entry, `nuocad/worker`; the first release, `v0.1.0`, was tagged 2026-12-20; between releases a host installs a tarball packed from a checkout | nothing | S |
| **E2** | The step registry (one registry with the agent plan's `CommandDef`), with an extension's reads and external commands beside its steps; `defineCommand` and the schema builder exported from `nuocad/sdk`; schema 2 (`requires`, `owner`, units, `release`); the loader's extension path; `batch`. **Partly done** 2026-11-23 (`docs/plans/2026-11-22-mcp-library.md`, "Built so far"): the registry with `registerExtension`, reads and external commands, `defineCommand` in `nuocad/sdk`, `owner` and units in the log, the loader accepting a registered extension's steps, `batch`. Open: `requires`, `release`, opening without the extension | E1 | M |
| **C1** | Components (decision 24): the ledger's scope widened to the component tree; `component` on every `op` entry, the root left out; `component.create` minting the component's id; the active component; steps, bodies and sketches scoped to their component and drawn in its frame; moving features and bodies between components; the browser tree. Every component sits once at its parent's origin until A1. **Done** 2026-12-18 (`CHANGELOG.md`): all ten component tree commands (`component.create`, `.activate`, `.activate.parent`, `.list`, `.rename`, `.delete`, `.from_bodies`, `.move_features`, `.move_bodies`, `.properties`) ported at `b01cd9515700`, extension `component: "own" | "active"` supported, browser component tree scoped per component, pre-C1 logs open as all-root unchanged | nothing | L |
| **E3** | The builder contract, the builder worker, regeneration by difference, the lock, registration by an embedding app; an extension step as a `CommandDef` whose `build` is its builder, its reads run with the builders, and its change report listing which values changed; an extension step that makes a part owning a component of its own. **Partly done** 2026-11-23 and 2026-12-18: the builder contract, regeneration by difference, the lock on owned steps, registration in code, `changed.values`, and the owned component (`component: "own" | "active"`). Open: the builder worker (builders and reads run in the runtime's process) | E2, C1 | M |
| **E4** | The wing: Studio's wing builder as a registered extension generating one half in a component of its own, its result checked against Studio's numeric references. Built in Studio's repository; the mirrored half is that component mirrored by `component.mirror` (A1, decision 46) | E3, K1 | M |
| **E5** | The zip loader, the manifest, the two version rules, "without the extension" in the UI | E3 | M |
| **E6** | Signing and the install review | E5 | S |
| **E7** | The SDK's UI: generated dialogs, context-menu entries that trigger an action of the extension on the selected step, part or assembly, widgets as data, canvases of the extension's own | E3 | L |
| **E8** | NuoCAD's viewport and tools as components a host places in its own shell (only if "whose app shell" is answered that way) | E7 | L |
| **E9** | Scripts: the script as a user extension inside the file, the type stripper, the editor | E5 | M |
| **M1** | Rename `BodyMesh` to `Tessellation`; `tessellate` takes a purpose. **Done** 2026-11-23: `tessellate(body, purpose, tolerance?)` with `display` and `print`; a print tessellation (`PrintTessellation`: positions, indices and face ranges only) is welded (`src/kernel/tessellation.ts`) and refused when it is not closed, is empty, or its weld gap passes the tolerance (a body far from the origin); `edgeDefects` is the closed-mesh rule M2's kind check can take | nothing | S |
| **M2** | `MeshBody` and `MeshSurface`: the stored form, the kind check, display, picking, measure for a `MeshBody`, the refusals. **Done** 2026-12-20 (`CHANGELOG.md`): `src/mesh/` (`TriMesh`, the weld, orientation, defects, display regions split at a 30° crease) and `src/kernel/meshbody.ts`; measure counts triangles as faces and distinct sides as edges, volume only when closed; a picked face selects the body and a tool that wants a face refuses it in upstream's words; fillet, booleans, thicken, sketch on face and distance refuse a mesh body. Clearance and interference with a mesh body come back unchecked (the distance refuses it) | M1 | M |
| **M3** | Mesh import with unit, gap and the original kept; the dialog's preview. **Done** 2026-12-20 (`CHANGELOG.md`): the readers (STL, OBJ, PLY, 3MF, glTF, GLB; `src/mesh/read/`) and the import pipeline (`src/mesh/import.ts`); `file.insert_mesh`, an owner step as `file.insert_step` is, with one locked `file.import_mesh` step per mesh in a component of its own, the file a design asset read again on every replay (decision 42); `units` required for STL, OBJ and PLY and overriding the unit a 3MF or glTF states (decision 45), `gap` required (decision 14), `up` for glTF; the app's Insert Mesh dialog with its per-mesh preview; the MCP server reads a file path; `mesh.convert` (the faceted solid, decision 44) from the app's face menu (Convert Mesh) or an agent. Open (`TODOS.md`): reconstruct and repair, OpenUSD, the app's Edit Feature on an import, a demo; agents have no read for the dialog's preview (an agent inserts, reads the steps' warnings and undoes) | M2 | M |
| **M4** | Mesh export (`file.save_mesh`) from the print `Tessellation`. **Done** 2026-12-16 for STL and 3MF (`CHANGELOG.md`): a read like `sketch.export_dxf` (no log entry, refused while a step fails, conflicts or is skipped, the bytes returned for the app to save); binary or ASCII STL, or 3MF with one object per body; upstream's quality chords or a chord in mm; the output unit named (STL has none; a 3MF says it in `<model unit>`); a body that is not closed refused with upstream's warning as the reason; the app's Save As Mesh dialog with a live triangle count and size, one file or one per body (a zip), its last settings kept in the preferences; each saved file recorded in the project's `evidence.jsonl` with its SHA-256 and log revision. 2026-12-17: a 3MF's Title, Designer, Description and LicenseTerms come from the design properties (`document.metadata.set`), as upstream's; more metadata is weighed in "Design properties in exports" above. 2026-12-18: those metadata texts and the object names read back as written (CR, and an attribute's tab and LF, as character references), characters XML cannot hold written as U+FFFD and invisible ones left out (`src/ops/unicode.ts`), each change named in the result's `warnings`; a deliberate deviation from upstream's `esc`. 2026-12-20: the MCP host writes the file (a `path` through the file tool, with an export record), and Also save as (`also_export`) writes STL and 3MF beside the design from the MCP server's `file.save` and the app's Save (decisions 39 to 41; "Exports written to files" above). 2026-12-20: a 3MF's CreationDate and ModificationDate from the log and each object's `partnumber` (owner's decisions in "Design properties in exports"). Open: `3mf-tagged`, 3MF objects with parts (after C1), upstream's per-format `file.export_stl` and `file.export_3mf`, `lay_on_print_faces` | M1 | S |
| **M5** | Mesh bodies in STEP: a STEP file's tessellated bodies (AP242 `TESSELLATED_SOLID`, `TESSELLATED_SHELL`, `TRIANGULATED_FACE`, read by OCCT with `read.step.tessellated`) imported as mesh bodies by `file.insert_step`; a mesh body exported by `file.export_step` as tessellated geometry beside the B-rep solids (upstream skips mesh bodies); `mesh.convert` as far as the faceted solid and `file.stl_to_step` (decision 44). Checked 2026-12-20 in replicad-opencascadejs 1.2.1: both `read.step.tessellated` and `write.step.tessellated` work, and a mesh reaches the writer as a solid of faces that hold only triangles, read back from a small tessellated STEP that NuoCAD writes (`BRep_Builder`, which makes such a face directly, is not bound). Both statics are on by default (`read.step.tessellated` 1, `write.step.tessellated` 2), so a STEP file's tessellated bodies already reach `readStep` as faces with no surface: M5 must turn them into mesh bodies rather than name their faces. The mesh to shape and back (`meshShape`, `triangulatedMesh` in `src/kernel/replicad.ts`, `src/mesh/step.ts`) is built and tested. **Done** 2026-12-20 (`CHANGELOG.md`): `readStep` turns a tessellated solid or shell into a mesh body or surface named from the file, `writeStep` writes a mesh body as `TESSELLATED_SOLID` (a mesh surface as `TESSELLATED_SHELL`) beside the B-rep solids, and `file.stl_to_step` is a read as `file.export_step` is (the STL an asset, the STEP text returned; `units` required, decision 45). Open: an app command for `file.stl_to_step` (`TODOS.md`) | M3, the STEP import and export (X1, X2) | M |
| **V1** | Results and overlays: stored results with their input hash and the stale mark, the three overlay kinds drawn from data, the results list | M2, E3 | M |
| **A1** | Occurrences: the ledger's scope widened to placements, a component placed once or several times, rigid placement and mirrored placement, copies (Paste vs Paste New), grounding, occurrences in the browser tree. **Done** 2026-12-20 ("Occurrences (A1)", `CHANGELOG.md`): `occurrence.copy`, `.move`, `.ground`, `.reparent`, `.properties`, `component.paste_new` and `component.mirror` ported at `b01cd9515700`, mirroring as upstream's `component.mirror` (decision 46), moves as amends (decision 47), placements drawn and exported in the world, a Placements folder and Move dialog in the browser | C1 | L |
| **A2** | References across components, with their conflicts, and each occurrence's resolved transform in the log. Part built 2026-12-20 (reads, named writes, `component.move_features`, `component.delete` by reference counting, the STEP case; decision 61); the frame mapping, occurrence path and resolved transforms are not built. Designed 2026-12-20 ("References across components (A2)", decisions 61 to 63): C1's refusals lifted for reads and named writes; the occurrence path where a component is placed twice; the reading step's captured frame; `component.move_features` no longer refused for a split reference; `component.delete` by reference counting with a warning; the STEP bracket case with its test and session, and the "activate the import's component" workaround removed | A1 | M |
| **A3** | Linked designs with parameter values | A1, P1 | M |
| **X1** | STEP export (`file.export_step`), upstream's flat structure: one product named after the file, each body a named solid (a surface body a named surface model), AP242 in millimetres, the header from the design properties (author, organization, description) with an empty time stamp so the same design gives the same bytes, characters past ASCII as the standard's escapes. A read like `file.save_mesh` (the text returned for the app to save, File › Export STEP…, an evidence record per saved file), refused while a step does not build or a requirement is not met. **Done** 2026-12-20 (`CHANGELOG.md`). 2026-12-20: the product's part number, description and revision and the header's time stamp ("Design properties in exports"); assemblies, `structure: products` and `instance_suffix` built 2026-12-20 ("STEP assemblies (after A1)"). Open: face names, colours and materials (NuoCAD's bodies have none), the provenance stamp (waits for `file.verify_export`) | nothing | S |
| **X2** | STEP import (`file.insert_step`), owner decisions 2026-12-20: **one body per solid**, each a step of its own (`file.import_body`, NuoCAD's own) that the import owns and locks as an extension step owns its steps (E3), in a component of the import's own named after the file; an imported body's faces named `f1`, `f2`… in the file's order and its edges and corners by their faces, and **later steps may reference them** (a sketch on a face, a fillet on an edge); each such reference records the file it was picked on (its sha256 and solid), so an amend of the import to another file asks again for it as a conflict. The file is a design asset (`assets/<sha256>.step`) saved in the project, so the design replays from the same bytes; names as upstream's `names: auto`; `up: y` for a Y-up file; `body_index` for one body; the MCP server reads a file path, the app's Insert STEP picks a file. **Done** 2026-12-20 (`CHANGELOG.md`). 2026-12-20: the import's component takes the file's top product's part number, description and revision ("Design properties in exports"); an assembly's product structure (nested components, a repeated part placed several times, `flatten`) built 2026-12-20 ("STEP assemblies (after A1)"). Open: colours, `names` other than auto, IGES (OCCT's reader in NuoCAD's build reads STEP only), opening a STEP file as a new design (`doc.open`), a demo | E3, C1 | M |
| **P1** | `parameters.*`, `expr.evaluate` and the `ExpressionEvaluator` seam (milestone 3); expressions in extension values; replay with values from outside | milestone 2 | M |
| **L1** | A library as an extension: kinds, with the interfaces they declare, and records in the manifest and `library/`, a library without code, records checked on load; a kind made by the library's builder or from a record's body file; the reads `partlib.kinds` and `partlib.records` and the library browser; inserting a part as an extension step that holds the record and owns a placed component | E5, A1 | M |
| **L2** | Interfaces: `partlib.interface`, the five types, a part placed by its fixed interface, interface values named in expressions and read by builders wherever the part's step stands, dependents regenerated in the unit of the change, the cycle refusal; a swap as an amend that keeps the fixed interface in place; `partlib.mate` and its owned holes | L1, K4, P1, A2 | L |
| **L3** | Entries made from designs: NuoCAD's builder for a kind whose body is a design with parameters; assembly entries with slots, inner parts as owned steps of their own libraries, interfaces passed outward, poses, the libraries an entry uses, a slot whose library is missing; `partlib.save_entry` and the user's library | L2 | L |
| **L4** | NuoCAD's general libraries, fasteners first: upstream's families and tables as records, the screw families as records of one kind with the head form a value (decision 36), `parts.library`, `parts.insert`, `parts.resize` and `parts.seats` answered from them, and `partlib.fasten`, the choice of fasteners for a mated interface | L2 | M |
| **L5** | The bill of materials: `assembly.bom`, `component.metadata` and `component.metadata.set`, with a record's part number and description as its component's metadata. **Done** 2026-12-20 without the records (`CHANGELOG.md`): a component's part properties (part number, description, revision, material, finish, bom_type, bom_quantity, virtual, free properties) as log steps; `component.create` takes `bom_quantity` and `virtual`; the bill of materials with upstream's rules (views flat, top and all; grouping by part number or definition; children; purchased contents; quantities in pieces or a length) as JSON or CSV text. Open: a record's part number and description as its component's metadata (needs L1), occurrence bom types and counts per placement (A1), mass (body materials), item numbers (`assembly.bom.renumber`, `assembly.bom.item.set`), `part_number_expression` (parameters), `name_split` (drawings), a Part Properties dialog and a Bill of Materials window in the app | C1 (the records: L1) | S |
| **L6** | A read that drives one dimension of a sketch through a range and answers where the sketch stops solving, with a four-bar and an over-centre retract as fixtures (decision 37). **Done** 2026-12-18 (`sketch.sweep`, NuoCAD's own registry read in `src/ops/commands/sketch.sweep.ts`, solver in `src/sketch/sweep.ts`): drives one driving dimension on a copy through `[from, to]` by `step` or `steps`, continuing each sample from the last solution, with adaptive step-halving refinement (`refine`) near failures and dead-zone re-entries, reporting per-sample status and named point paths, solvable sub-ranges, `stopped_at`, `first_failure` and `refinements`; checks the 2D linkage only (no collision detection or 3D motion). Verified against closed-form four-bar and over-centre retract geometry (`tests/sketch-sweep.test.ts`, session `sketch-sweep`) | nothing | S |

S1, E1 and M1 wait for nothing and touch different files. E2 and E3 can be built before
solids exist, tested with an extension that generates a sketch and an extrude.

C1 waits for nothing and goes first among what is open: it changes what every log entry carries
and what every command acts on, so the later steps build on it rather than being reworked for it.
It touches `src/log/**`, `src/ops/replay.ts`, `src/ops/registry.ts` and the browser
(`src/ui/**`), so it runs beside the sketch and solid work but not beside the open part of E2 and
E3 or the runtime-and-replay items in `TODOS.md`. Until 2026-12-01 A1 carried the component tree
and waited for K3; the tree moved to C1, and A1 now waits for C1 alone.

L1 to L6 are the part libraries (decisions 25 to 33), with K4 for the holes of their mating
features. L3 does not wait for A3: a library entry is not a linked design ("Open", "How a library
entry gets into a design"). L6 needs the sketcher only and can be built at any time.

The combine half of K3 is built (2026-12-13, #45): `solid.combine`, `solid.extrude`'s `operation`
and `targets`, the kernel's boolean (`GeometryKernel.boolean`) and the roles of a boolean's
result (`docs/cad-api.md`). Three things here go through that one boolean and its role rules, and
build none of their own: K4, because a hole is a cut; the holes `partlib.mate` owns (L2); and a
pocket an extension's builder cuts ("Open", "How a pocket for a placed part gets into a body").

The MCP server a host builds from NuoCAD's is not a step of this plan: stage 4 (the MCP adapter)
of `docs/plans/2026-11-21-agent-interface.md` delivers `nuocad/mcp` and `nuocad/mcp/server`, the
host's options, the protocol messages that list and describe commands across processes, and the
handlers for external commands. E2 and E3 deliver what it serves of an extension: its reads and
external commands in the one registry, and the change report of its steps.

## Done when

- A design with a root and two components: a sketch and an extrude made with a component active
  belong to it, stay there through undo and replay, and a reader of the log alone names each
  step's component. A log written before C1 opens as all-root and replays unchanged.
- A wing made in Studio's wing builder is one step in the log that owns a component of its own,
  opens in standalone NuoCAD without the extension as locked loft steps in that component under a
  warning, and with the extension's zip installed as one editable wing step.
- Changing the wing's chord writes one unit, undoes as one, and a later step that refers to the
  wing's skin still resolves.
- A user confirms `release`, edits a generated loft by hand, and the extension, loaded again,
  leaves those steps alone.
- An STL file imported with a unit and a gap becomes a `MeshBody`, measures a volume and exports
  again; one with a hole becomes a `MeshSurface` and says where it is open.
- A bracket modelled in the root on the faces of a motor imported from STEP follows an amend of
  the import, and an amend to another file once its faces are picked again. Deleting the motor's
  component keeps the import steps the bracket uses, warns naming the root, and the bracket keeps
  its shape (A2, met 2026-12-20).
- An aircraft is an assembly of components, each placed in its parent, and a part attached to a
  face of another component follows it. A reader without the kernel finds the attached part's new
  transform in the log.
- Twin fins placed off-centre and mirrored across the centre plane land on opposite sides at the
  same offset as a hand-placed pair.
- A script of a few lines makes a row of holes and is one step.
- An extension writes a pressure result over a wing. The file reopens in standalone NuoCAD without
  the extension and shows the overlay with its legend; changing the wing marks the result stale.
- A library zip without code loads, and a part from it is inserted and placed. The file opens and
  rebuilds with the library removed, the part locked under a warning naming the library. A record
  added to the zip is a new part in the browser (L1).
- A motor is swapped for one with another bolt pattern and length: its fixed face is where it was
  to within tolerance, the holes `partlib.mate` cut in the mount have the new pattern, a wall
  whose thickness is an expression of the motor's length has moved, and the swap undoes as one. An
  extension step that reads the part's envelope has regenerated its pocket in the same unit (L2).
- An assembly entry with a slot is inserted and the part in the slot swapped: a custom part
  between two interfaces has its new length. A user's own assembly saved as an entry is inserted
  into a second design, where its slot takes another part (L3).
- `partlib.fasten` puts screws of the pattern's thread and a standard length into the holes of a
  mated interface, and a swap to a larger thread replaces them (L4). The bill of materials lists
  them on one row with their count and part number (L5).
- A four-bar sketch driven through its range reports the angle at which it stops solving, and an
  over-centre linkage reaches its lock (L6, **done** 2026-12-18: `sketch.sweep`, `tests/sketch-sweep.test.ts`, session `sketch-sweep`).
- `scripts/test.sh` replays a recorded session for each of the above.
- On every release tag, CI checks the published package: a fresh npm project with only Node
  installs the released NuoCAD package and builds the plate of `tests/sessions/plate.nuocad`.

## Risks

- **Log size.** A wing of ten sections rewrites ten point lists per change, on the order of tens
  of kilobytes of log before compression [estimated, not measured]. The walk over the log is
  linear per mutation today (`TODOS.md` "Incremental replay"), so long sessions on an aircraft
  slow down before that item lands. Measure with E4.
- **One WASM trap stops every build in the process** (`TODOS.md` "One document's WebAssembly trap
  stops every document"). An aircraft is many bodies in one process. Studio's notes record that
  OCCT's loft aborts unpredictably when a section list ends in a point; K1 needs the supervisor or
  the blunt-end rule Studio uses.
- **A contract that moves under an extension.** `docs/cad-api.md` §9 lists five contract breaks so
  far. Generated steps are recorded with their decisions, so an old file keeps building; a builder
  written for the old contract does not. The SDK range is what says so.
- **Extension UI code runs with the app's rights.** A builder is contained in its worker; `ui.js`
  is not. A signature says who wrote it, not that it is safe. Before the store, UI code needs
  isolation or review.
- **A public UI interface while the UI still follows upstream.** NuoCAD's shell tracks
  solidcraft's, which was redesigned once already (`TODOS.md` "Upstream's shell redesign"). The
  surfaces above are chosen to bind as little of the shell as possible.
- **Two sources of truth for an extension step.** Its values and its generated steps can disagree
  after a file is edited by other software. The hash in `decided` finds it; the extension then
  offers to regenerate or to `release`. An occurrence's stored transform is a second derived value
  with the same treatment: replay checks it against the transform it resolves and raises a conflict
  when they disagree.
- **A record that is wrong.** Nothing checks a record against the real part, and a wrong bolt
  circle makes a mount that does not fit, found only after it is printed or milled. A record says
  where its dimensions come from (measured, a datasheet, a standard), and the browser shows it.
- **How far a swap reaches.** A swap runs every builder and regenerates every mating feature that
  reads the part, in one unit. In an aircraft with a propulsion unit, eight servos and their
  pockets, one edit touches many steps, and the walk over the log is linear today. Measure with
  L2, with the log growth of an inserted assembly, whose steps are all entries of the file.
- **Interfaces are a public format.** Once other people's libraries declare `bolt_pattern`, a
  change to its values breaks them. The five types carry the SDK's version, and are kept few.
- **Many kinds, many commands.** Each kind is a command, so a few libraries add some hundred
  entries to `list_commands`. Its filter keeps the answer short, and `partlib.kinds` is where an
  agent looks for a part.
- **Result size.** A dense pressure field for each analysis case, kept for several cases, can
  outweigh the design by far. Results are assets that compress in the zip, and the results list
  lets a user delete them.

## Not in this plan

- **The extension store:** the same zip from a server, with accounts, upload and review.
  Publishing a user's library entries to other people waits for it (decision 33).
- **Mesh editing UI** (decision 15) and tools that change a mesh's vertex count.
- **Joints, motion and an assembly solver** (`joint.*`, `assembly.constraint.*`). A library
  assembly has poses, and a mechanism in one plane is checked as a sketch (L6); a mechanism that
  moves in space waits for joints.
- **Materials of bodies** (upstream's `material.*`, in the ledger's scope but not a step of this
  plan), and with them mass from density and a tapping drill read from the body.
- **Parts downloaded from suppliers,** and a kind that extends another kind.
- **`mesh.convert` beyond the faceted solid** (decision 44): upstream's recognised cylinders and planar shoulders,
  its `reconstruct` method and `repair`.
- **Finer face names for lofts,** beyond `start`, `end` and `skin`.
- **Animated overlays, slices and volumes** of results, beyond the three overlay kinds of V1.
- **Incremental replay** and the kernel supervisor, which are their own `TODOS.md` items and
  become more pressing here.
