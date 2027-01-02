# Plan: extensions, mesh bodies and assemblies (NuoCAD as the base of Wingwright Studio)

Written 2026-11-18 from the code of PR #14 (construction replay), merged into `main` as `c3a43e5`;
this plan builds on its project file and log loader. Studio's side was read at `e76948d`. Status:
planned; S1 (spline curves) built 2026-11-18, with ellipses and Curvature (`CHANGELOG.md`), E1 (packaging) built
2026-11-22 (`docs/library.md`), M1 (`Tessellation`, `tessellate` with a purpose) built 2026-11-23, M4 (STL and 3MF export,
`file.save_mesh`) built 2026-12-16, C1 (components) built 2026-12-18 (`CHANGELOG.md`), K4 (`solid.hole`) and L6 (`sketch.sweep`, planar linkage motion check) built 2026-12-18, X1 and X2 (STEP export and import) and M2, M3 and M5 (mesh bodies, mesh import, mesh bodies in STEP) built 2026-12-20, AP1 (appearances), AP2 (3MF colours) and AP3 (STEP colours) built 2026-12-20, P1 (parameters and expressions) built 2026-12-20, L5 (the bill of materials: part properties and `assembly.bom`) built 2026-12-20, A1 (occurrences) and STEP assemblies built 2026-12-20, A2 (references across components, decisions 61 to 63) built 2026-12-20 with its frame mapping and the STEP case, K5 (solid patterns) built 2026-12-25, E10 (file formats as extensions, imported materials, Blender files) built 2026-12-28, the rest not built.
A3 (linked files: linked STEP files A3a, linked designs A3b) planned 2026-12-20 (decisions 54 to 57); A3a built 2026-12-20 ("A3a as built"), A3b planned in full 2026-12-20 (decisions 64 to 67; 67 changed by the owner 2027-01-01) and built 2027-01-01 ("A3b as built").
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
  hand in `DesignOps` (`src/ops/cadops.ts`). `upstreamId` and `canonicalId` are separate fields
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
  `not_started`, so a body has no material yet. *(2026-12-27: `material.*` is ported, `library.*` stays out; see
  "Materials of bodies" under "Appearances".)*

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
    *Revised 2026-12-20 (decision 46):* the mirror is upstream's `component.mirror`, and every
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

## Decisions (owner, 2026-12-20): linked files

Made in the planning session for step A3 (linked designs), after STEP import (step X2) was built. The design is
"Linked files (A3)" under "Design"; numbered 54 to 57, the block "Decision numbers reserved for open branches"
below keeps for this branch.

54. **A3 is planned now and built after A1 and P1 are merged,** its linked-STEP half (A3a) included, though A3a needs
    neither: A1 (occurrences) and P1 (parameters) were being built beside it, and both change the import's component
    and its values. A3a is planned in full; A3b (linked designs) is outlined, its open points left to its own
    planning.
55. **When an import's file changes, its bodies and faces are matched by geometry,** not numbered again in the new
    file's order. A reference to a face found again is rebound to it, so a sketch, fillet or hole on it stays there; a
    face that is gone, or that two new faces match equally well, leaves each step using it a conflict the user resolves
    by picking. This holds for Update Links, Relink and any amend of the import's `path`.
    Upstream numbers a STEP body's faces by the file's order and only warns after an update ("What solidcraft has");
    NuoCAD departs on purpose, as references bind to what they meant and never break silently.
56. **A changed file is shown, never read in on its own.** The browser marks each linked import Linked, Changed,
    Missing or Unchecked; opening a design names its changed and missing files in a notice; nothing changes until the
    user runs Update Links, which reports per file what was kept, moved, new and gone and which steps lost a reference,
    and undoes as one. Upstream reads changed files in on open by default.
57. **A linked file that is gone leaves the design building from the copy it last read.** The link shows Missing
    with its file, Update Links lists it as failed and changes nothing, Relink picks the file's new place (upstream
    refuses Relink for a STEP link), and Break Link keeps the copy as a plain import.

## Decisions (owner, 2026-12-20): appearances

Asked when body colours were planned (steps AP1 to AP3, "Appearances" under "Design"); each answer was the
recommendation. Numbered in this branch's reserved block, 58 to 60 (the table below).

58. **Upstream's `appearance.*` comes into the port's scope; `library.*` stays out.** All ten appearance commands
    become ledger rows. The fourteen `library.*` commands manage library files in folders on disk, which the browser app
    cannot reach, and stay excluded.
59. **STEP import reads colours from the file's text.** replicad-opencascadejs 1.2.1 binds the classes that write STEP
    colours (`STEPCAFControl_Writer`, `XCAFDoc_ColorTool`, `Quantity_ColorRGBA`) but not `STEPCAFControl_Reader`, the one
    OpenCascade reads them with. NuoCAD reads `STYLED_ITEM` → `COLOUR_RGB` and `SURFACE_STYLE_TRANSPARENT` itself, as
    upstream's own reader does, and matches a face by its place in its shell's face list. No WASM build of NuoCAD's own.
60. *(2026-12-28: still so for the looks a design gives; imported meshes show their file's materials, decision 69.)*
    **A look is a colour, an opacity and a name; no PBR.** The twenty plain named looks of upstream's library come along
    ("ABS - Red", "Glass - Clear" at 25 % opacity). The `pbr` key, the six PBR finishes and the forty starter recipes
    are refused by name with the reason: NuoCAD's viewport has no PBR renderer.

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
    transforms wait for A1. A1 (#80) landed without them; the owner then had them built in #78 as
    upstream has them ("Frames, as upstream at `b01cd951`" under "References across components
    (A2)").
62. **A step may change a body of another component,** as upstream allows when the body is named
    (a fillet made in the root on an imported motor's edges, a cut through a placed part,
    upstream #21156). The body stays in its own component and the step in the one it was made in.
63. **Deleting a component deletes only the steps nothing outside it uses** (reference counting),
    and warns, naming the components that still use the rest. The kept steps stay in the deleted
    component in the history before the delete: from the delete onwards the component and its
    bodies are gone, while what was built on them keeps its shape and still follows a change to
    them. Neither refused, nor a conflict, nor a cascade into other components (the three
    alternatives offered).
68. **Paste New copies moved work as upstream does, whole** (2026-12-21). Asked when A2 was built: A1's Paste New
    refused a component whose history moved bodies or steps between components, which includes every component made
    from bodies. Of three scopes offered (upstream's core with frozen snapshots; a narrow one without them, still
    refusing a body moved in; all of upstream), the owner chose all of upstream, in #78: frozen snapshots, outside
    changes brought in or frozen, folding, and the check of the copy ("Paste New of moved work, as upstream" under
    "References across components (A2)").

## Decisions (owner, 2026-12-28): Blender files, imported materials, file formats

Asked when Blender import was planned (step E10). The owner approved 69 and that new file formats come in through the
extension mechanism (71), and asked for the glTF import to be as good as possible with the new materials (72); 70 and
the details of 71 and 72 follow from those and were settled while building.

69. **An imported mesh shows the materials its file gave it,** an exception to decision 60: base colour, opacity,
    metalness, roughness, glow, and the images for them, for bumps and for shaded corners. Not all that Blender or glTF
    can say, and none of it can be given to a body in NuoCAD: a look stays a colour, an opacity and a name.
70. **The file's materials show unless the design gives the body a look** (its own, its component's or its physical
    material's); clearing the look brings them back. A mesh that is one plain material all over has that as its imported
    look instead, as an imported STEP body does, so it is exported and listed as any coloured body.
71. **A file format is an importer of an extension, and a file is converted once, as it is inserted,** into a `.glb`
    the design keeps. So a design opens and rebuilds without the extension, a replay never reads the old format, and an
    importer may take its time or name companion files it misses. NuoCAD's own formats (decision 43) stay in the core.
72. **What a better reader changes in an existing design is recorded, not applied:** the improved glTF reading (posed
    bones, shape keys, instances, hidden nodes) holds for new imports; one made before keeps the shape it had.

The next free decision number is 73.

## Decision numbers reserved for open branches (2026-12-20)

Decisions are numbered across this whole file, and branches built in parallel kept taking the same next free
number. Each open branch that adds decisions numbers them in its own block, whatever order the branches merge in:

| Branch (step) | PR | Decisions | Numbers |
|---|---|---|---|
| `ungerik/parameters-expressions` (P1: parameters and expressions) | #84 | 6 | 48 to 53 |
| `ungerik/linked-designs-step` (A3: linked designs, STEP update links) | #74 | 4 | 54 to 57 |
| `ungerik/body-appearances` (body colours and appearances, STEP colours) | #77 | 3 | 58 to 60 |
| `ungerik/cross-component-references` (A2: cross-component references, STEP faces) | #78 | 3 | 61 to 63 |
| `ungerik/linked-files` (A3a built, A3b planned: linked files) | #87 | 4 | 64 to 67 |
| `ungerik/cross-component-references` (A2: Paste New of moved work) | #78 | 1 | 68 |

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
  once `material.assign` is ported. *(2026-12-27: it is; a body's material is read by `inspect.measure`. The tapping
  drill still waits for the mating step.)*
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
| `file.insert_step` `link`, `component.links`, `component.update_links`, `component.break_link` on a STEP file | a STEP import kept linked to its file (the default where there is a disk path) and read again when the file's bytes change; faces numbered `face:<k>` in the file's order, so a reordered file moves references to other faces with a warning; changed links read in on open by default; `component.relink` refused for a STEP link | A3a, with three departures (decisions 55 to 57); "Linked files (A3)", "What upstream does" |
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

`DesignOps` dispatches by hand to commands generated from upstream's registry. The registry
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

### Reusable components for embedding apps (2026-12-22)

The read-only part of E8 (placing the viewport and tools in a host shell) is useful whichever shell Studio adopts.
`nuocad/viewer` ships `DesignViewer` from the same package as the runtime and SDK. It takes a full snapshot,
provides its own camera and PNG capture, and renders
independently of the app using the same software renderer as headless agent pictures. See [the host example](../library.md#read-only-react-viewer).
The MCP view tools can render the same design and move their own camera. They cannot address a third-party
React instance because the host owns its lifetime and no mapping from an MCP session to a viewer exists.

**Candidates for further package entries**, in recommended order, pending a host that needs them.
Keep the single versioned tarball so the snapshot and storage contracts stay aligned.

| Candidate | What the host gains | What to extract first |
|---|---|---|
| Project thumbnails and picker | A gallery for local, cloud or GitHub projects without opening the CAD editor | Once storage PR #89 lands, extract its project grid with preview URLs, callbacks and styles. Keep authentication, loading and deletion in the host. |
| Headless picture generation | Server-side thumbnails from snapshots without React, a browser or an MCP server | Wrap `sceneOfSnapshot`, `renderScene` and PNG encoding behind one function. Leave mesh internals and label passes private. |
| Project and storage helpers | Read previews and project files in a browser or Node without importing the runtime or MCP | Once storage PR #89 lands, separate browser-safe project codecs from the Node-only filesystem and Git adapters. |
| Construction replay | Embed a tutorial with playback, steps and narration | Separate the playback clock and per-player state from `replay.ts`, the editor camera, tools and global store before exposing `ReplayBar`. |

Keep the browser tree, timeline, parameter dialogs and editing toolbar in `nuocad/ui` until a host can explicitly
supply selection, command dispatch and undo. The compass and navigation controls are part of the viewer.
Exporting them separately would require a public camera controller and lifecycle.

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
- **Moves amend the placing entry** (decision 47), in upstream's two spaces: `local` is the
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
- **Mirror** (decision 46) records its result as data, resolved after every step so it follows:
  as instance an `occurrence.copy` with `mirror: {of, plane, axis, mid}`, its transform
  `T = inv(Wparent)·Rplane·Wsource·Rown`, where `Rown` reflects the part in its own mid-plane
  across `axis`; as opposite hand a `component.create` with the same `mirror` and one NuoCAD-own
  `component.mirror.body` step per body (`{source, axis, name}`), which reflects the body in its
  component's origin plane and waits for every step of the source's component. Every mirror
  follows its source: `follow: false` is refused.
- **Moving geometry between components:** features (`component.move_features`) are refused when the
  two components stand in different places or one is placed more than once: geometry is built in its
  component's frame, and moving it with its placement is not ported. Bodies (`component.move_bodies`)
  move there since 2027-01-01, in two steps of one change: a move in the component they leave, which
  puts them where they have to be in the other's frame, and the transfer.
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
  world coordinates (`TODOS.md`); joints, `occurrence.drag` and `.enable` stay
  `not_started`. `occurrence.align`, `.bom_type` and `component.copy_bodies` came 2027-01-01
  (`docs/plans/2027-01-01-agent-cad-commands.md`).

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
  `<component>:<n>`), the rigid group upstream holds an import in until `component.unlock`, MAPPED_ITEM placements.
  `matrix` and `tolerance` were built with P1 (below).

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
  one-based) may be numbers or length expressions, one naming a parameter followed when it changes. **Built**
  2026-12-20 on P1's branch, which landed second: the step keeps `matrix` as given, and the builder places its own
  component's entry (`CommandDef.ownPlacement`), so a parameter change amends that placement, unless it is grounded
  or was moved since.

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
- **Placement is rigid** (decision 46, which replaced decision 23's mirrored placement). A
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
      part; the face's own shape stays live. A sketch on another component's
      construction plane (`capture_sketch_plane_placement`) records its placement the same way
      (2026-12-22); a construction plane itself is measured from its own component's geometry only.
    - **Pinned at the To pick** (`PickedPlacement`, `pin_picked_placements_in` in
      crates/engine/src/cmd/component.rs 2443): an extrude To another component's face or corner
      records that component's placement relative to the extrude's own, a step in the root
      included (upstream has no root exception), and reads the face through it. Upstream pins
      every other component with bodies; NuoCAD pins the To object's, the only one the pick reads.
      NuoCAD has no From Object.
    - **The reader's frame captured** (`Feature::profile_frame`, `ReadFrames`): an extrude,
      surface extrude or sweep of another component's profile sketch, or a pipe along another
      component's path sketch (upstream `constructor_profile_sketch`), made below the lowest component holding both
      (upstream `cross_component_profile_frame_for`: not by that ancestor itself), records its own
      component's transform relative to the ancestor when made, and again when an amend changes
      its sketch; replay uses `inv(captured) · live source-in-ancestor`, so the body follows the
      sketch's component and not its own. Where the step's sources (an extrude's sketch and its To
      object, a sweep's profile and path sketches) have different ancestors, each is read live. A
      pipe's or sweep's 3D wires stored in world space are read through `inv(W(reader))`
      (`path_with_frame`). NuoCAD has no revolve that builds a body.
    - **Recorded** (`src/ops/frames.ts`): the step's `decided` holds each frame as a placement of
      12 numbers (row-major 3×4): `placement` on a sketch.create on a face or a construction plane and on a solid.mirror in
      one (2026-12-22), `placements` on a
      projection or a constraint on model geometry (by the reference's place in `refs`, null for a
      reference read live; left out when every one is), `to_placement` on an extrude's To face or
      corner, `profile_frame` on an extrude, surface extrude, sweep or pipe as above. An
      amend keeps them unless it picks again (a sketch.create sending `plane`, a new `to` or
      `refs`, a new `sketch`, or a pipe's new `path_sketch`, for `profile_frame`), which records the placements as they stand
      then; a step without one reads live. A rebind that gives a sketch another plane or face, or a
      mirror or an extrude's To another face or corner, records that pick's placement, by the same
      rules, in the resolution's own `decided` (`placement`; 2026-12-22), since the new one may be of
      a third component. For a sketch it is null for one read live, and a rebind without one (an older
      design's) keeps the sketch's own. The rebind a changed linked file writes keeps the placement
      the step had.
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
      *(Decided 2026-12-23)* Every command that joins refuses it too (`applyTool`), where upstream
      takes the body out of every placement without a word. The rule is `losesPlacements`
      (`src/ops/frames.ts`): the used-up body's component, or one that holds it below the lowest
      component it shares with the body that takes the result, is placed more than once. So a part
      placed once in a part placed twice counts, which upstream's Combine misses. A step counts
      the placements made before it. A call that would leave a body of an earlier step in fewer places
      than it stood in, as itself or as a part of the step's result, is refused (`placementsLost`,
      `src/ops/cadops.ts`): one that uses up a body placed again since, or that joins it to a target
      placed less often. A change that repairs a broken step is compared with the design before the
      break (`beforeBreak`): a join that had used the body up in the same places loses nothing and
      builds again (owner). A design saved before with such a join
      opens with that step failed (owner).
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
  - **Paste New of moved work, as upstream** (decision 68; upstream `crates/engine/src/cmd/component_clone.rs`,
    `component_clone_external.rs`, `component.rs` 1306 at `b01cd951`). A1's Paste New re-lands every live step of the
    component's tree under new step ids and refuses a tree holding a `component.move_bodies` or `.move_features` step,
    so it refuses every component made with `component.from_bodies`. Lifting that refusal by itself is wrong: the copied
    `move_bodies` names the original body's maker, so the copy takes the original body into itself (the probe of
    2026-12-20) and the original component is left empty. Upstream's rules, and where NuoCAD maps them:
    - **What is copied:** the steps of the component and the components inside it, by the component each step is in
      now (upstream `owned_feats`, cc 816), in log order, as today. Upstream's `move_features` leaves no step behind
      (it rewrites a feature's component in place), so the copy sees only the current owner; NuoCAD's
      `component.move_features` steps are not copied, as each copied step lands where it stands now. A
      `component.move_bodies` between two components of the copy is copied with both ends remapped
      (`transfer_into_copy`, cc 2177).
    - **A body made outside and moved in** (`component.from_bodies` is the common case): upstream never copies the
      outside steps that made it. It freezes the body (`freeze_body_snapshot`, cc 648): a STEP export as an import
      named `"<body> Base"`, first among the copy's new steps, in the copy of the component it was moved into, the body
      as it stood right after the move that brought it in, else just before the first copied step that changes it, else
      as it is now (cc 981-1034); the entering move becomes no move. NuoCAD writes the body with the kernel's
      `writeStep`, adds the file to the design's assets (`assets/<sha256>.step`, as an imported file) and lands a
      `file.import_body` step for it; the body it makes takes the copy's ` (n)` name. The copied steps that read the
      original body's faces, edges or corners are given the snapshot's faces (`f1`, `f2`… in the file's order), each
      matched to the face it was written from (upstream `step_export_with_face_ids` and the rebinding of anchors on
      frozen bodies, cc 1847-1921). The result lists such bodies in `frozen_bodies`. A mesh body moved in is refused
      with upstream's reason ("Paste New of a reassigned mesh body is not supported yet").
    - **Outside steps that change a copied body** (`plan_external_features`, cce 477-771): a step outside the tree that
      only changes or removes bodies of the copy, whose kind upstream classifies and whose inputs and helper sketches
      all lie in the tree, is brought into the copy, into the copied body's component at its place in the history,
      moved by the frame change between the two components (`frame_delta`, cce 218: refused for a component placed more
      than once) and narrowed to the copied bodies (`prepare_brought_feature`, cce 826). Any other change is frozen
      where it happened: the copy removes its body (`"<body> External Update"`) and imports a new snapshot; a removal,
      or a move out, becomes a removal (`"<body> External Remove"`); a body that comes back is frozen again just before
      the move that brings it back (cc 1049-1153). Copied or brought steps that only shaped a body before its last
      snapshot are dropped, with upstream's notice ("`<body>` copied as it was after `<step>`: its earlier features
      were folded into the copy", cce 738-755). When the copy with brought steps does not build, it is made again with
      every brought step frozen instead (cc 737-757).
    - **A body made inside and moved out** is removed in the copy where it left (`"<body> External Remove"`, at the
      move's place), and a body made by a copied step that is now outside the tree for any other reason is removed
      after the copy's last step (`"Assigned-out bodies"`, cc 1507-1522).
    - **Removing a body** needs upstream's `solid.remove` (`features_more.rs` 88, `eval_more.rs` 151: `bodies`, the
      named bodies leave the design at the step), which NuoCAD lacks; it is ported first as a command of its own, its
      bodies bound by their makers' step ids so a rename keeps it.
    - **What the copy still uses outside** stays on the original's steps and bodies, each reported in `notices` in
      upstream's words ("`<step>` retains external linked body `<body>`", "… retains external exact face attachment to
      `<body>` (producer `<step>`)", "… retains external feature reference `<step>`", cc 1670-1830). A copied step that
      would change a body outside the copy is refused, as upstream ("copy would modify a source body; external
      destructive dependencies are not supported", cc 2004), and so is one that would remove one (cc 2001).
    - **Frames and paths:** a copied step's recorded `profile_frame` is computed again when its profile sketch was
      brought into another component, and cleared where it becomes the identity in one component
      (`rebase_owned_profile_frame`, cce 910; cc 1325-1331); a `path` (the occurrence ids naming one placement) into
      the copied tree is re-rooted at the copy's placement and each later occurrence mapped, and one through an
      occurrence outside the copy is refused (`cloned_path`, cc 76).
    - **The copy is checked:** after the copy is built, each copied body is compared with the one it copies (volume,
      area, centroid, bounding box and 27 probe points, `material_probe_matches`, cc 41 and 1925-2052), and the copy
      that does not reproduce one, or that changes an original step's result, is refused whole ("copy did not
      reproduce body …", "copy geometry differs for body …", "copy would change an original feature's error state").
    - **Shared with A3b:** Break Link of a linked design (decision 64, planned in #87) copies a history in and keeps bodies as plain
      imported bodies when the copy does not build them; the snapshot, the face rebinding and the check are written
      as helpers it can reuse.
    - **Steps:** PN1 `solid.remove`. PN2 moves inside the copy, `move_features`, bodies moved out, the refusals of a
      copy that changes the original, `notices`. PN3 frozen snapshots of bodies moved in, the face rebinding,
      `frozen_bodies`. PN4 outside changes frozen where they happened, a body moved back, folding. PN5 outside changes
      brought in, the frame change, the frozen retry, `profile_frame` and `path` in the copy. PN6 the check of the copy.
      Each lands with its tests (upstream's `component_clone_tests.rs` cases where NuoCAD has the features) and a
      recorded session. **PN1 to PN6 are built (2026-12-21):** `src/ops/pastenew.ts`, `src/ops/copycheck.ts` (the
      check, with `bodyDiffers` for Break Link), `tests/paste-new-moved.test.ts`, `tests/copycheck.test.ts`. The check
      probes the kernel's print mesh with upstream's ray-parity containment (the kernel has no point-in-solid test),
      compares surface bodies by their measures only, and needs no certified prism (NuoCAD's volumes are exact). Left,
      as `TODOS.md` says: an extrude up to a face or corner is brought only within one frame (upstream moves its To
      pick by the frame change); upstream's cases that use `solid.move` (ported 2026-12-22). Outside this
      plan, upstream's Paste New also pastes from another design and into an existing component, which NuoCAD's
      `component.paste_new` does not take.
- **A design linked into another** (`component.insert_design`) is how one part kept in a file of
  its own is used in several designs; a part from a library is not a link ("Part libraries").
  With parameters (P1) the link carries values for the linked design's parameters, which is how
  one landing-gear design gives every aircraft its own leg length. A linked design is replayed
  with those values and written to nothing. "Linked files (A3)" below plans it, with linked STEP files.

### Linked files (A3)

Planned 2026-12-20 (decisions 54 to 57); A3a (linked STEP files) built 2026-12-20, as "A3a as built" below records, and
A3b (linked designs) planned in full the same day ("Linked designs (A3b)", decisions 64 to 67; 67 changed by the owner
2027-01-01) and built 2027-01-01 ("A3b as built"). A link is a component whose content comes from a file
outside the design and is read again when that file changes. There are two kinds, built as two steps:

- **A linked STEP file (A3a):** upstream's `file.insert_step` with `link: true`, on top of STEP import (X2).
- **A linked design (A3b):** upstream's `component.insert_design` of another `.nuocad` file, placed (A1) and with
  parameter values (P1).

#### What upstream does

Read at `b01cd951` (paths in `~/Projects/solidcraft`; CL is `crates/engine/src/cmd/component_link.rs`):

- **The link.** `add_step` (`crates/engine/src/cmd/file.rs:798`) keeps a `DesignLink`: the file's absolute path, the
  SHA-256 of its bytes and the names it read. `link` defaults to true where there is a disk path; the web app keeps a
  copy. The Import feature stores the STEP text, so a design opens without the file.
- **Faces.** A STEP body's faces are `face:<k>` in the file's order (`crates/doc/src/lineage.rs:877-895`); no face
  names are carried for STEP (CL:2602-2610). After an update a sketch on `face:k` binds to whatever face is k-th now,
  with the warning "refers to a linked face by its place in the file; check its attachment after this update"
  (`crates/doc/src/face_anchor.rs:462`). The geometric fallback, a face on the old surface at the sketch's stored
  pick point, runs only when `face:k` no longer exists (`face_anchor.rs:427`). A fillet's edges, named by their two
  faces, resolve by name again or fail. Bodies are matched by the names read, then by record names (CL:6703-6850).
- **Update Links** (`component.update_links`) answers `updated`, `unchanged`, `failed` (`[{component, name, error}]`)
  and `warnings` (features that newly fail). A STEP file is parsed again on every update and counts as unchanged when
  the text read is the same (CL:5378, 6004).
- **The UI.** The browser badges a linked component Linked, Changed, Missing or Unchecked
  (`crates/ui-egui/src/browser_links.rs`), refreshed when the links change and when the window regains focus; the
  context menu offers Update Links on a Changed one. On open, changed links in the design's folder (or a folder the
  user allowed) are read in without asking (`linked_source.rs:330-410`, preference `update_changed_links`, default
  true); links elsewhere ask Load / Not now.
- **A missing file.** The bodies are kept. `component.links` answers `found: false` with `state` (`missing`,
  `unreadable`, `not_allowed`) and a `reason`; Update Links names it in `failed` ("keeps its bodies") and goes on.
- **Relink and Break Link.** `component.relink` refuses a STEP link ("break the link and insert the new file",
  CL:7136-7140). `component.break_link` keeps the bodies as plain imported bodies.

#### Where a link lives

The core reads no files: `file.insert_step` takes an asset's name, and the app and the MCP server read the file and put
its bytes in the assets, which are content-addressed. So a link is two things the import step already has or can hold:

- **The copy is the asset.** A linked import is an ordinary X2 import whose `path` names `assets/<sha256>.step`, the
  bytes last read, saved in the project file. The design builds from it everywhere, with the outside file or without.
  A revised file is a new asset, and an amend of the import's `path` to it rebuilds the import by difference, as any
  amend of an X2 import does.
- **The link is a value of the import step:** `link: { file, relative? }`. `file` is the outside file's absolute path
  as the host read it (upstream stores the same). `relative` is the same file relative to the project file's folder,
  written when the design has a project file and the linked file lies in that folder or below it. A host looks at both
  places: `relative` against the project file's folder, and `file`. Where only one holds a file and its bytes are the
  copy's, that is the link's file. Where only `relative` holds a file, `file` is gone and the bytes differ, the file at
  `relative` may be an unrelated one beside a project saved elsewhere, so the link is `ambiguous`. Otherwise the one
  file found is the link's file, so a project folder moved as a whole keeps its links and a Save As into another
  folder still finds each file at its absolute path. Where both hold files and their bytes differ, the link is
  `ambiguous` too. An ambiguous link's `component.links` entry names the paths, its badge shows Changed, and Update
  Links leaves it alone until a Relink picks the file. Nothing in the log is
  written again on Save As: the log is append-only, and an amend there would let undo bring back a path meant for the
  old folder. The app in a browser knows no path: it writes the file's name as `file` and a new random `handle` id,
  and keeps the file's handle in the browser under that id ("In the browser").
- **The MCP server reads only below its root** (`nodeStepReader` in `src/mcp/files.ts`, confined to the folder the
  server was started for, symbolic links followed). A link whose file lies outside that root is in `component.links`
  as `state: "not_allowed"` and in Update Links' `failed`; a design opened by a server started for another folder sees
  its links that way until it is started for a folder that holds them.
- **Upstream's contract stays the caller's.** An agent sends `file.insert_step {path: "/x/bracket.step", link: true}`;
  the MCP server reads the file, puts it in the assets and sends the core `path: "assets/<sha256>.step", link: {file:
  "/x/bracket.step"}`. `link` defaults to true where the host can read the file again (the MCP server with a path, the
  app with a file handle) and false elsewhere, as upstream's; the app in a browser without file handles (Firefox,
  Safari) still links by the file's name, its badge Unchecked until Relink… gives it a handle (owner, 2026-12-21: one
  behaviour across browsers). The core refuses `link: true` that no host turned into a record.
- **The log treats `link` as any value.** Undo, retract and replay need nothing new; an amend that removes `link` is
  Break Link.

#### Commands

| Command | Runs in | What it does |
|---|---|---|
| `file.insert_step` `link` | the core, with the host filling the record | as above |
| `component.links` | a core read, the host adding the file's state | each linked import: `component`, `name`, `step`, `path` (`assets/<sha256>.step`), `file` as stored, optional `relative`, `handle`, and `read_at`, `importer: {format: "step"}`; the host adds `found`, `changed` (the file's SHA-256 against the asset's name), `state` (`missing`, `unreadable`, `not_allowed`, `ambiguous` with both paths, or `needs_permission` in a browser) and `reason`, as upstream's; since 2026-12-30 `older_units` marks an import whose file's units an older version read too small |
| `component.update_links` | the host (a file-io handler in the MCP server, an action in the app) | for `component`, `components` (at most 1,000) or every link: reads the file; one not found or unreadable is in `failed` and keeps its bodies; one whose SHA-256 is its asset's is `unchanged` without being parsed (the asset's name is its hash; upstream parses again), unless it is marked `older_units` and `keep_units` is not `true` (since 2026-12-30, upstream #40672: it is updated to `complex_unit_factors: true` for its real size); each changed one is added as an asset. Then one call of `component.apply_link_update` with every updated import (forwarding `keep_units`). Answers upstream's fields and the `report` below |
| `component.apply_link_update` | the core | `updates: [{step, path, link?, body_index?}]` (1 to 1,000 entries, nullable `link`) and optional `keep_units` (default `false`: an `older_units` import gets `complex_unit_factors: true` even when `path` is unchanged; `true` keeps its saved unit reading), assets the host already added: `asset.add` checks pending additions too (so an oversized file can fail individually while other updates proceed), and `apply_link_update` checks the assets the log keeps plus every new one together against the project's limits and refuses the whole update, naming the size it would reach, before writing anything; then matches each import's bodies and faces, old file against new ("Matching bodies and faces"), and writes every amend, resolution and requirement amend it decides in one unit, so one undo restores every import. The batch mutation of today takes registered commands and cannot group `amend` and `resolve` (`src/ops/cadops.ts` batch, `src/runtime/protocol.ts`); this command is the one unit. An agent with assets of its own may call it directly |
| `component.relink` | the host | another file for a STEP link (decision 57; upstream refuses): `link` changes and, when the bytes differ, `path` with it, through `component.apply_link_update`, so it is matched as an update is; an `older_units` import keeps its saved unit reading on relink |
| `component.break_link` | the core | an amend that removes `link`; the bodies, their faces and every reference stay, with upstream's notice that a STEP file has no history |

The rest of upstream's link vocabulary (`insert_design`, `set_link_parameters`, `link_mode`, `extract`, `copies`,
`replace_with_link`) is A3b's (built 2027-01-01, "A3b as built" below).

#### Matching bodies and faces when the file changes (decision 55)

What X2 does on `main` (since #66): an imported face's role is its place in the file (`f1`, `f2`…, edges and corners
by their faces), and each reference to it records the file it was picked on (`decided.sources`, `src/ops/sources.ts`:
per import its role reaches, `<sha256>#<solid>`, also through a cut's `<import>:f6` and a fillet's kept `f6`). When
the import reads another file, every such reference is a conflict, answered by a rebind (a `resolution` entry, which
records the new file's sources) or a retract. Nothing moves silently, but a revised part with one hole moved asks again
for every pocket and fillet on it (`TODOS.md` "STEP: carry references across a changed file"). A3a keeps that model
and answers most of those conflicts itself:

- **When, and where.** Whenever an import's `path` changes: Update Links, Relink, or an amend of `path` an agent or the
  dialog sends (the core sends such an amend through the same matching). The matching is a phase of its own in the core,
  `component.apply_link_update`, run before the rebuild. The import's builder cannot do it: a builder sees one set of
  values, not the steps it generated before, and runs no kernel (`BuildContext`, `src/ops/registry.ts`;
  `rebuildExtension` calls it for the old and the new values apart, `src/ops/cadops.ts`). The phase reads both files
  through the kernel (the old asset is still in the design, since the log names it), decides, and writes its decisions
  as values, so the builder stays a pure function of them and a later unrelated amend (Break Link, a rename) builds the
  same bodies.
- **What it writes on the import: `bodies`,** a map from a local to a body of the current file, for every body the
  file holds (`{"body-1": {solid: 3, name: "Bracket"}, …}`), and `next`, the next free local number. `body_index`
  stays what it is, a filter: the builder generates one `file.import_body` per entry of the map, or only the entry at
  `body_index`'s place, so amending `body_index` alone or clearing it works as today. An import without `bodies`
  (every X2 import) builds as today, `body-<k>` from place `k`, and gets its map on its first update. An update that
  changes `path` alone amends `body_index` to the matched body's new place; one that sends `body_index` with `path`
  takes it as given, a place in the new file.
- **Parts and placements, for an assembly (since A1).** An assembly import generates a `component.create` per part,
  local `part-<n>`, and an `occurrence.copy` per further placement, local `use-<n>`, where `n` is the STEP entity number
  of the part's product definition or of the placement's NEXT_ASSEMBLY_USAGE_OCCURRENCE; its bodies are `body-<k>` by
  their place in the kernel's read, each in its part's own frame (`assemblySteps`,
  `src/ops/commands/file.insert_step.ts`, "STEP assemblies (after A1)"). A file written again usually renumbers its
  entities and may reorder its solids. Without matching, every part, placement and body of a revised file would be a
  new step: every reference into it would be orphaned, and every placement the user moved would be back where the file
  puts it. The rebuild keeps a moved placement as the user left it ("a placement the user changed since stays theirs",
  `rebuildExtension`, `src/ops/cadops.ts`), but only while the placement keeps its local. So the map covers every local
  the import generates. `parts` maps a part's local to its product definition in the current file, `uses` maps a
  placement's local to its usage, and each `bodies` entry also names its part's local. The builder takes the locals
  from these maps, so a matched part, placement and body keep their step ids.
  - A part matches by its product's name, else by its part number (PRODUCT.id), when exactly one old and one new part
    carry it. Otherwise it matches by its bodies: the new part holding the matches of most of the old part's bodies,
    clearly ahead of the second.
  - A matched part's placements match by the usage's name where it is unique within the part. Otherwise each old
    placement takes the new one nearest to where it stood in the old file, within tolerance, one to one.
  - A matched placement nobody moved takes the file's new place; one the user moved stays where it was moved, and the
    report says so. An old placement not found again goes, and its moves go with it; a new one comes in where the file
    puts it.
  - Bodies are then matched within each matched part, in the part's own frame, so a moved placement does not disturb
    the geometry match. A body that moved to another part is a new body there: a step that lands in another component
    is made again (`rebuildExtension`).
  - A change of structure is matched by the same rules: an assembly read flat (the tree no longer followed, or
    `flatten` changed) has no parts, so every old part is gone and the bodies are matched across the whole import.
- **Bodies first.** A new body matches an old one by the file's solid name when exactly one old and one new body carry
  it; otherwise by geometry, each pair one to one and the best candidate clearly ahead of the second:
  - a solid: volume, area, centre of mass and bounding box within tolerance;
  - a surface body: area, face count and bounding box within tolerance (the kernel measures no volume or centre of mass
    for an open shell: `Measures`, `src/kernel/types.ts`);
  - a mesh body or mesh surface (a file's tessellated solids and shells, step M5): triangle count, area and bounding
    box within tolerance. Its faces are not matched: a sketch, a fillet and a distance refuse a mesh body, so only the
    body as a whole can be referenced, and a matched mesh body keeps its step and those references.
  A matched body keeps its local, so its step id, and keeps the name it had (a rename in the new file is not followed).
  A new body gets `body-<next>`; an old body not found again leaves `bodies`, its step goes, and references into it are
  orphans. An import whose one `body_index` body is not found again keeps its copy and is listed in `failed` (when
  every submitted import fails matching, `component.apply_link_update` refuses with `Disabled`).
- **Faces within a matched body,** in three tiers (after brepjs's `shapeRef`: never silently the wrong
  entity). Every tier matches one to one: an old face whose best new
  face is also another old face's best, or a new face two old faces would take, is ambiguous.
  1. **Exact:** the same surface type, area, centroid and normal within the kernel's tolerance, and no other face of
     either body with the same descriptor. A file that only reorders its faces matches in this tier wherever its faces'
     descriptors differ; two faces alike (two equal coaxial rings on one plane) go to the next tier.
  2. **Moved:** the same surface type, a centroid within 2% of the old body's bounding-box diagonal (a normalization
     proposed here, not `docs/design.md` "Tolerance"'s parameter-domain default), a normal within an angle, neighbours
     across its edges that matched to the old face's neighbours, and a best candidate clearly ahead of the second. The
     angle, the area band and the margin of "clearly ahead" are set by A3a's fixtures and recorded in the plan.
  3. **Ambiguous or not found:** no match. A face split into two or two faces merged into one are not found.
  - The match is a map from each old role to its new one (`f7` → `f3`). An edge follows when both its faces matched,
    the old body had exactly one edge between them and the new body has exactly one: `f7|f9` becomes `f12|f3`, its
    faces sorted as the kernel names them (`namedTopology`, `src/kernel/replicad.ts`). An edge with a `#2` sibling
    and a corner with a sibling of the same faces do not follow; references to them stay conflicts. An `edge:<k>` (an
    edge with one face) cannot be picked (`numberedRole` refuses it) but may stand in a log written by hand; it does
    not follow either.
- **Rebinds, recorded in the same unit.** The references a step holds now are read from its params (every face, edge
  and corner reference at any depth, as `entityRefsIn` in `src/ops/sources.ts` reads them for `decided.sources`). For each, the phase takes the effective binding:
  the role an earlier resolution rebound it to, with that resolution's sources, if one did; else its own, with the
  step's `decided.sources`. A reference first made to a modelled body and rebound to an imported one is found this way,
  its sources only in the resolution. Where the new file makes the binding stale, the phase matches its role in the
  file the binding was picked on (its sources name the asset, kept in the design), so a reference left unresolved two revisions ago is matched from its own file, not
  the last one. A match appends a `resolution` under the reference's original conflict key (the latest on the path
  wins, so it replaces an earlier rebind) with the new role and the new file's sources. Replay and opening never match:
  they apply the resolutions as any other, so one log gives one binding everywhere, and one undo takes the update and
  its rebinds back together. A reference that did not match stays a conflict, with candidates, answered by a pick as
  today. One resolution is written per stale reference that matched, not per face.
- **References a step no longer holds are not checked.** Today a rebind's recorded sources are checked even after the
  step stopped using that reference (a sketch amended from an imported face to `XY` keeps its old resolution in the
  log, and `staleReference`'s second loop in `src/ops/replay.ts` reads it). A3a checks a resolution only while its
  conflict key belongs to a reference the step's params hold, so an update raises no conflict about a face no longer
  used, and a reference rebound onto an imported body is still checked.
- **A moved face is rebound and reported.** It was matched within the moved tier's tolerance, so it is the binding
  diff's silent rebind, not its `suspect` row (a move beyond tolerance, a conflict; `docs/design.md` "Binding diff").
  The resolution carries `match: "moved"` as a field of the entry beside `sources`, not inside `decided`: a
  resolution's `decided` must be exactly a choice (`isResolutionChoice`, `src/log/document.ts`), so the fold reads
  `match` apart, keeps it with the resolution, and the timeline can show it.
- **Clearance requirements.** A requirement's face operands (`a_faces`, `b_faces`, `along.normal`) name imported faces
  too, but today record no sources (`withSources` takes only `op` and `amend` entries), and requirements have no
  resolutions (`src/ops/requirements.ts`). A3a records sources for them, so a requirement on a file that changed is
  in conflict and never measured against another face. The phase amends a requirement whose faces all matched to the
  new roles in the same unit, recording each role's old and new name and the new file's sources (also for a face whose
  role stayed). Today any change of `a_faces`, `b_faces` or `along` is a weakening (`loosens`,
  `src/ops/requirements.ts`) and is refused without a reason; A3a makes one exception: an amend from the matching
  phase that changes only face roles, each to the face matched for it, is not a weakening. The same change sent by
  anyone else still is. A requirement with a face not matched stays in conflict until the user picks or retracts it.
- **A canvas on an imported face** is rebound like a sketch. Today a canvas's conflict is taken for an edge
  (`referenceKind`, `src/ops/projectedGeometry.ts`, falls back to `edge` for `canvas.insert`), so a face rebind of it is refused;
  A3a names it a face.
- **Part properties follow the file unless the user set them.** The import's component takes the part number,
  description and revision of the file's top product when the step lands, and an amend to another file reads them
  again (`importPartProperties`, `src/ops/replay.ts`; "Design properties in exports"). So an update brings the
  revision's values in, while a `component.metadata.set` the user made after the import still comes later in the log
  and still wins. The report lists each property the new file changed, and whether the user's value hid it.
- **Looks (since AP1 to AP3, #77).** A look the user gave an imported face is an `appearance.assign` (or `.paste`,
  `.replace`) property step that names the face as `{step, role}`, which `entityRefsIn` reads, so the matching rebinds
  it as it rebinds any other reference. A3a checks two things on `main`: that a property step whose face went stale
  is a conflict, as an op's is; and that `entityRefsIn`, which reads at most 1000 items of an array, reads a look's
  whole list (up to 10000 faces). The colours a file carries are the import's own look, read again from the new
  file (AP3, decision 59).
- **The kernel** gives each face of a read its descriptor beside the topology: surface type (plane, cylinder, cone,
  sphere, torus, B-spline, other), area, centroid, normal, and the axis and radius of a surface of revolution.
- **Cost.** Candidates are pruned by surface type and a spatial grid; a body of a few thousand faces should match in
  well under a second [estimated, not measured]. A3a measures it on its largest fixture. *(Measured 2026-12-20: 4000
  faces of a body moved as a whole, every face on the moved tier, match in 43 ms, 750 ms without the grid; a denser
  body, each face within reach of several others, in 0.35 s against 5.1 s. `tests/link-update.test.ts`.)*

#### What Update Links shows (decision 56)

- **In the browser tree,** each linked import's component carries a badge: Linked (the file is the copy), Changed
  (the file's SHA-256 differs from the asset's name), Missing, or Unchecked (not looked for yet, or the browser needs
  permission). It is refreshed when the design opens, when its links change and when the window regains focus, as
  upstream's.
- **On open,** a notice names the changed files ("2 linked files changed: bracket.step, cover.step") and the missing
  ones, with Update Links as its action. Nothing is read in on its own. Only files the host can read without asking are
  looked at: in a browser, a handle whose permission is already granted; the rest stay Unchecked and the notice counts
  them ("3 linked files not checked"), as no state can be known without reading the file.
- **The Update Links dialog** (File › Update Links…, and the context menu of a Changed or Missing component) lists
  every link with its file, its state and when it was read; the Changed ones are ticked; each row has Relink… and
  Break Link. When any link is marked `older_units` (saved by a version that read a compound inch unit as 1 mm), the
  dialog also shows a **Keep Saved Size** checkbox (off by default, so Update gives the ticked ones their real size
  even when the file did not change; on keeps their saved size).
- **After the update, a report per file:** parts and placements kept, new and gone, and the placements kept where the
  user moved them; bodies kept, new and gone; faces kept, moved, new and gone; part properties the file changed; the steps that
  now conflict, each opening its conflict to pick; and each reference rebound to a moved face, selecting its step. One
  undo restores every import as it was. When the project's assets near the project file's limits ("Risks", "Every
  revision of a linked file stays in the project"), the report says so.
- **For an agent,** `component.update_links` answers the report as data beside upstream's fields:
  `report: [{component, file, parts: {kept, new, gone}, placements: {kept, new, gone, user_moved}, bodies: {kept, new,
  gone}, faces: {kept, moved, new, gone}, properties, conflicts, moved_refs}]`;
  `conflicts` as step ids, `moved_refs` one entry per rebound reference, `{step, from, to}` (the roles before and
  after).

#### When the outside file is gone (decision 57)

- The design builds from the asset; no step fails.
- `component.links` answers `state: "missing"` with a reason; the badge shows Missing; opening names it in the notice.
- Update Links lists it in `failed` ("keeps its bodies: <reason>", as upstream's) and updates the other links.
- Relink… picks the file's new place; when its bytes differ from the copy's it is matched as an update is.
- Break Link removes the record and keeps everything else.
- A project file sent to someone else opens and builds the same; its links show Missing, or Unchecked in a browser.

#### In the browser

Recommended, not put to the owner: the app reads a linked file again only through a file handle the browser keeps.
Chromium's File System Access API gives one with Insert STEP's picker (`src/ui/file.ts` uses it for Open and Save);
it is kept in IndexedDB under the link's `handle` id (`src/ui/linkHandles.ts`), which each insert and Relink writes
anew, so undoing a Relink brings back the record that names the handle before it. Handles are pruned only when no
saved file can name them (`HandleRecord`: refused/cancelled inserts drop at once; saves mark every handle their log
names as saved and never drop them; replacing an unsaved design drops this tab's unsaved handles; opening a design
drops unsaved handles written by tabs whose Web Lock is gone and not named in the opened log nor in a kept copy). Reading a handle needs
the user's permission, which Chromium asks for when a handle is first read after the page loaded; the app asks on
Update Links, never on open, so links not yet granted are Unchecked until then. In a browser without the API (Firefox,
Safari) the badge is Unchecked and Update Links asks the user to pick the file. The MCP server reads paths directly,
below its root ("Where a link lives").

#### A3a as built (2026-12-20)

What the build settled that the plan above left open, and where it departs from the wording above:

- **The maps are lists.** The schema has no record type, so `bodies` is `[{local, solid, name?}]`, `parts`
  `[{local, product}]` and `uses` `[{local, usage}]`, beside `next`; each local appears once (`check` refuses a
  repeat). A body's `name` is the name the matching kept; a body new to the file takes a name clear of the names the
  matched bodies keep.
- **The bands** (`MATCH`, `src/ops/linkMatch.ts`), set by the fixtures in `tests/link-update.test.ts`: two bodies alike
  within 0.25 of each measure (positions as a fraction of the old body's diagonal); "clearly ahead" is a second
  candidate scoring at least 1.5 times the best plus 0.05; the exact tier is 1e-6 of the diagonal (at least 1e-7 mm) for
  centroids, 1e-6 for areas and radii and 1e-6 rad for normals; the moved tier is a centroid within 0.02 of the
  diagonal, a normal or axis within 10°, an area within 0.5 and a radius within 0.25 of the old face's, with at least
  half of the neighbours that matched already agreeing; a placement is found again within 0.05 of the whole file's
  diagonal of where it stood.
- **The one body of its kind left** on both sides, after names and geometry, is the same body changed: its faces are
  then matched on their own tiers, which take no face that is not clearly the one. A box that grew keeps its step; the
  faces that moved too far are conflicts.
- **Candidates come from a grid** by surface type and place, a cell as wide as the tier's reach (the measured cost
  above).
- **Placements:** only further placements (`occurrence.copy`) are matched and reported; a part's first placement is its
  `component.create`, which goes with the part. A revised file that lists a part's placements in another order does not
  move which one is the part's own.
- **What does not follow:** a reference by index (`{step, index}`, not a role) that its step recorded no role for (a
  fillet's edge picked by index follows, as the role it recorded when it landed; an index alone does not say whether
  it counts faces or edges), an `edge:<k>`, and a bare face role when two changed imports lie behind it (a role
  qualified by its import, `<import>:f6`, follows through that import). Each stays a conflict, as on `main`. An edge
  or a corner that shares its faces with another (`fA|fB` and `fA|fB#2`, numbered by place) follows to the one of its
  new siblings nearest where it was, moved as its faces moved, when the siblings are as many as before and the
  nearest is clearly nearest (`mapReference`, `src/ops/linkUpdate.ts`; session `step-link-siblings`).
- **The project's size:** an update whose copies take the project's parts or file past 80% of its limits answers a
  warning (`apply_link_update`'s `warnings`, `update_links`' and the report's), naming the share and what to do.
- **When it was read:** `component.links` answers `read_at`, the time of the import's insert or latest amend (an
  update, a relink), for the dialog's column.
- **An amend of `path`** of a `file.insert_step` goes through the same matching, the amend's other values passed with it
  (so it is matched as Update Links is). One whose `body_index` or `flatten` is an expression (P1) is rebuilt as an X2
  amend, its references conflicts, as the matching needs the numbers before replay. Once an update wrote the maps, an
  amend of `body_index`, `flatten` or `up` on the same file goes through the matching too, since the builder takes only
  the bodies and parts the maps name; another body of the same file is a step of its own. An MCP amend of a linked
  import to another file by its path writes the new link record, so Update Links does not read the old file back.
- **Resolutions of references a step no longer holds** drop out of the fold when the step is amended (a resolution
  whose reference the step's params did not hold just before the amend), not only out of `staleReference`'s check: an
  old resolution would otherwise come back to life when a later amend picks the same face again.
- **One update logs as plain amends do.** The first import's rebuild takes the call's own `operationId`; the others,
  the rebinds and the requirement amends get the unit's next ones.
- **Clearances:** the matching's amend of a requirement records each face's role before and after
  (`decided.matched`, also for a face whose role stayed). A requirement amend anyone sends that names a face records
  the file the face is picked on now (a requirement has no resolutions to do it), and stays a weakening asked why
  (`loosens`, upstream's rule for `a_faces`).
- **The report** names parts, placements and bodies by name (a body by the name it has in the design, a placement as
  `<component> (<step>)`); `conflicts` holds the steps and requirements whose references into the import the update
  could not carry.
- **The MCP server** keeps its confinement boundary at the startup root (`nodeLinkFiles`, `src/mcp/files.ts`;
  `linkHandlers`, `src/mcp/links.ts`) and resolves/writes `relative` against the open design file's folder (tracked
  dynamically via `onFile` across `doc.open` and `file.save`).
- **The app** (`src/ui/linkHandles.ts`, `src/ui/links.ts`, `src/ui/dialogs/UpdateLinksDialog.tsx`): a browser without
  file handles (Firefox, Safari, the file input) still links an inserted STEP file, by its name only, as "In the
  browser" has it (its badge stays Unchecked; Relink… refreshes the copy there without adding a handle); "Where a link
  lives" had `link` default to false without a way to read the file again, and the owner chose the link by name on
  2026-12-21. Update does not open a picker for such a link (a browser allows one picker per click): it lists it as not
  updated and points at the row's Relink…. A file whose size and time did not change is not read again when the window
  regains focus. The dialog shows the Read column (`read_at`), warnings in the report, and a `Pick again…` button on
  each feature conflict row (opening the step's editor; requirement conflicts omit `Pick again…` and clicking their
  label focuses the requirement). The notice is drawn over the viewport, as the wheel hint is, since the status line
  has no action, and updates on File › Open, Take over and New Design (clearing on New Design); handles are pruned
  under the four rules in "In the browser".
- **Agent parity in the app** (`src/ui/agent/links.ts`): an agent connected through the app's Agent access reads
  `component.links` with its host fields (`found`, `changed`, `state`, `reason`), runs `component.update_links`
  through the `file` tool for handles the browser lets the page read without asking (`queryPermission: "granted"`),
  and runs `component.apply_link_update` and `component.break_link`. Ungranted or missing handles report
  `needs_permission` / land in `failed` naming what the person clicks, and `component.relink` is refused `Unavailable`
  because a browser gives a page no file by its path and opens its file picker only on the person's click
  (`TODOS.md`). The MCP server runs all of them.

#### Linked designs (A3b)

Planned in full 2026-12-20 on the A3a branch, after A3a was built. Upstream read at `b01cd951` (CL is
`crates/engine/src/cmd/component_link.rs`, EX `crates/engine/src/cmd/component_extract.rs`, DL
`crates/engine/src/cmd/design_link.rs`). Four points were the owner's, decided as decisions 64 to 67 at the end of this section; the rest
below is recommended and not put to the owner. A2 (references across components, #78), whose frames and occurrence
paths a reference into a placed linked design reads, is now merged on `main`, so A3b is unblocked.

##### A3b as built (2027-01-01)

Built on the branch of `docs/plans/2027-01-01-agent-cad-commands.md`, from upstream at `ca999a7d`, with the four commands the plan
below had put off (`component.link_mode`, `.extract`, `.copies`, `.replace_with_link`) and `file.package`. The code is
`src/ops/linkedDesign.ts` (reading a design to be linked), `src/ops/linkedRead.ts` (its replay and the cache),
`src/ops/historyCopy.ts` (steps copied from one design to another), `src/ops/commands/linked.ts` and `src/project/content.ts`.

- **Steps.** `component.insert_design` is one step that generates steps, as a STEP assembly's import does: a
  `file.import_design_body` for each body, and with `structure` a component and its placements for each component of the linked
  design. The bodies come from a replay of the copy, kept by the copy's SHA-256 and the link's values.
- **References** name the body's generated step: `{step: "<generated>", role: "<generated>:<inner step>:<role>"}`, and an inner
  import's source is kept under `"<generated>/<inner import>"`. Decision 67 first had them name the link step; the owner changed it to
  this on 2027-01-01.
- **Update Links, Relink, the badges and `component.apply_link_update`** take both kinds of link. A file whose content is unchanged
  (the log without its header line, `designContent`) is no change. A file that links back to this design is refused in the host, which
  knows the paths (`linkCycle`).
- **Break Link** (decision 64) copies the history in, with the links inside it, to 32 levels; one whose history does not build the same
  bodies here keeps its bodies, and `notices` says so. Bodies the user moved, coloured, left out of the mass, used up or deleted stay
  so, and a design linked inside the linked one keeps its one component. A suppressed link is broken with everything that was not built
  before staying suppressed; where a body would change all the same, the inner link keeps its bodies without their history and a notice
  says so (`tests/broken-links.test.ts`).
- **Suppression and component deletes.** `component.links` lists a suppressed link with `suppressed: true`. `component.extract` refuses
  a component with a suppressed feature and names it. `component.copy_bodies` and pasted copies leave suppressed features out and say
  so (`left_out`). `component.delete` counts suppressed features as if they were built: it keeps what one outside uses, what one inside
  cuts into a body outside, and any `solid.remove` made in a deleted component of a body outside it, built or suppressed. Where a
  deleted component had to do with what stays (something in the design is suppressed, was moved into or out of it, or was used up in
  it), `file.package` and `component.break_link` copy the whole history with the deleted component, so a copy always does what the
  original does; `file.package` says so in `notices`, and `keep_history: false` leaves every feature out. Else nothing of a deleted
  component is in the copy. A linked design that is also placed outside a deleted component keeps its link.
- **Packages (`file.package`).** A package holds no folder path of a linked file, also not inside designs that stay linked files in the
  package, and drops folders from the text (`intent`) that says what a relink or insert was done for; over MCP a relink's `intent`
  names only the file (`src/mcp/links.ts`).
- **Extract and notices.** `component.extract` links a component with components inside it with `structure: true` (upstream puts all
  bodies into the one component) and takes the design's unit (`document.units`) with it. A component whose bodies were built or changed
  by steps outside it is refused. Requirements, saved sections and parameter groups stay behind, which `notices` says. The file's
  parameters are not bound to this design's (as upstream). A name with a dot gets `_` for it. Through `nuocad-mcp` the new design is
  written to a file on disk; in the open app it stays inside the open design as an asset and `notices` says so. Link replies (such as
  `component.replace_with_link` and `component.update_links`) report `material_changed` in `notices` when a linked body has another
  material.
- **Left:** extensions of a linked design in `requires` (decision 66), which waits for that header; an Insert Design… dialog in the app
  (the commands work through Agent access with an asset, and through the MCP server with a path); faces of a STEP file imported
  *inside* a linked design, which become conflicts when that import reads another file (A3a matches only its own imports).

##### What upstream does

- **`component.insert_design`** (CL:94-115, 4499-4852) takes a `.sc` file's `path` (or an open `document`), a
  `configuration`, `parameters` (`{name: expression}`), a `name` (the file's stem), a `parent` and a placement (`translate`,
  `axis`, `angle`, `origin`, or `matrix`). It refuses a design linked into itself and a link cycle (CL:4622-4643). It
  opens the other design, replays it with the configuration row and the link's values, refuses one with a failing
  feature unless `allow_failing_features` (CL:1752-1755), and keeps the result as evaluated solids in one Import
  feature: the history stays in the other file. `DesignLink` (`crates/doc/src/document.rs:6856-6918`) keeps the path,
  the configuration, the parameters and a content hash of the design's authored parts (`file_sha256`, CL:2203-2262),
  so saving the other design again unchanged is no change.
- **`component.set_link_parameters`** (`crates/engine/src/cmd/link_parameters.rs`): `component`, `parameters` (at most
  64, each at most 4096 bytes), `merge`; it stores the values and runs Update Links on that component in the same undo
  step. A parameter the design no longer has fails the link's read, and Update Links keeps the old bodies.
- **Break Link** (EX:1723-2031) copies the linked design's whole history into the component under new feature ids, as
  Paste from Another Design does (`component_clone.rs:1287-1313`), its user parameters with it (a clash renamed `w_2`,
  reported as `renamed_parameters`), the bodies keeping the host's names, looks and picks. When the copied history does
  not build the same bodies, the component keeps its bodies without history and says so. Links inside the linked
  design are broken the same way, recursively, to 16 levels (`MAX_LINK_DEPTH`, EX:1718); a STEP link inside comes in as
  imported bodies.
- **Nesting:** a link cycle ("component link cycle (a design can't be linked into itself): A → B → A",
  `crates/engine/src/lib.rs:166-168`) is refused at insert, Relink, Update and Save As and only warned about on open.
  A host keeps the bodies of its linked designs, so reading goes one level; designs saved without them read up to 32
  levels (`OPENING_DEPTH`, CL:817).
- **References across the link** (`crates/doc/src/face_anchor.rs:17-44, 395-466`, `lineage.rs:877-925`): the host's
  body name, the host's Import feature and a digest of the face's name in the linked design. A STEP body inside the
  linked design keeps its place-in-file face names, so nothing finds its faces again when that file changes.
- **Extensions:** upstream has none. Its feature kinds are a closed set; its plugins add importers and tools, and a link
  through an importer records the plugin and its version (`LinkImporter`, `document.rs:6920-6937`).

##### Recommended design

- **The copy and the step.** The linked project file is an asset, `assets/<sha256>.nuocad`, as a STEP file is.
  `AssetStore.add` takes project files (a zip whose log reads), and the save's list of assets a design uses and the
  missing-asset check on open learn them (`src/ops/assets.ts`, `src/ops/cadops.ts`, `src/runtime/runtime.ts`). The
  link is one step, `component.insert_design {path, name?, parent?, parameters?, link, matrix?}`, which makes the
  component and its first placement as `file.insert_step` does (A1). Unlike a STEP import it generates no steps: its
  bodies are the linked design's, replayed from the copy's log and assets with the link's values by a replayer of its
  own and written to nothing, as upstream keeps evaluated solids and not history. Each body keeps its own step ids
  behind the link (below), so a body the linked design still makes keeps every reference into it. A body is named
  in the host as the linked design names it, a name the host already holds taken as Paste New takes one.
- **Replay and cost.** The replay of a linked design is cached by the copy's SHA-256 and the link's values, so a host
  with five placements of one part, or two links of one file with the same values, replays it once. A change of the
  link's values replays it again. The linked design builds as it does on its own: a step of it that fails is in its
  component's warnings, and the rest of its bodies come in (upstream refuses a failing design unless
  `allow_failing_features`; NuoCAD's replay never refuses on open, so the link takes what builds and says what did
  not).
- **Parameter values.** `parameters: {name: expression}` set the linked design's user parameters by name, evaluated in
  the host (so `w = host_width + 2` follows the host's own parameters, P1). `component.set_link_parameters
  {component, parameters, merge?}` is one amend of the link step, its values checked against the copy's parameters; a
  name the copy does not hold is refused at its pointer. An update to a version without a parameter the link sets is
  in `failed` ("the new version has no parameter `w`") and keeps the old copy, as upstream's.
- **Changed.** A link is changed when the linked design's content differs from its copy's: the SHA-256 of its log's
  entries and its assets' names, not of the file's bytes, so saving the other design again (a new `saved` time in the
  log's header) is no change, as upstream's content hash. `component.links` answers `importer: {format: "nuocad"}`.
- **Update Links, Relink and the badges** work as for a STEP link (decisions 56 and 57). The linked design's step ids
  are its own and stay from version to version, so a reference into it survives an update while its step and role still
  resolve, without any matching; a step gone or a role it no longer has leaves the references into it conflicts, as in
  any design. The one matching an update is to run is A3a's, for a reference into an imported body inside the linked design
  whose import now reads another file (decision 67's sources record which). It is not built yet ("A3b as built", Left).
- **Nested links** are the linked design's own steps, its copies its own assets, so they replay from the copy as it
  was saved. Update Links of the host reads the host's links only; a nested link changes when the linked design's
  author updates it and saves (upstream with linked bodies saved behaves the same). A cycle cannot exist among copies,
  which are content-addressed; a file that links back to the host is refused at insert, Relink and Update ("a design
  can't be linked into itself: A → B → A", upstream's wording). Links nest up to 32 levels (decision 65).
- **Agent parity.** The MCP server reads a `.nuocad` by path as it reads a STEP file (file-io, below its root), so
  `component.insert_design {path: "/x/bracket.nuocad"}` works for an agent as upstream's; the app's Insert Design…
  takes the file from a picker and keeps its handle as Insert STEP does.
- **Not ported:** configurations (NuoCAD has none: `configuration` and `configuration_identity` are refused), `reuse`
  (a further placement is `occurrence.copy`), `structure` and `flexible` (the linked design's components are flattened
  into the one component, as upstream's default), `linked_bodies` (the copy is the asset; the host saves it whole),
  `link_mode`, `extract`, `copies` and `replace_with_link` (later).

##### Steps

- **A3b1:** assets for project files; `component.insert_design`, its replayer and cache; `component.links`, Update
  Links, Relink and the badges for a design link; `component.set_link_parameters`; references into a linked design
  (decision 67); tests on two fixture designs (a parametric bracket, and a design holding a STEP import), a session for
  each command. Needs A2.
- **A3b2:** Break Link of a design link (decision 64) and the extensions the link brings (decision 66).

##### Decisions (owner, 2026-12-20): linked designs (A3b)

Put to the owner as four questions on the A3a branch; three as recommended, decision 65 not. Decision 67 was changed by the owner on
2027-01-01, after A3b was built.

64. **Break Link copies the linked design's history in,** as upstream: the linked log's steps are copied into the
    component under new step ids (as Paste New copies steps), its user parameters with them (a name the host holds
    renamed `w_2` and reported), the host's references into the link moved onto the copied steps through the map of old
    to new ids, all in one unit. When the copied steps do not build the same bodies, the component keeps the bodies as
    plain imported bodies and says so. Links inside it are broken the same way.
65. **Links nest up to 32 levels** (upstream's `OPENING_DEPTH`; the recommendation was 16, upstream's Break Link
    limit). A deeper link is refused at insert and Update; one met on open builds to 32 levels and names the rest.
    Break Link (decision 64) goes as deep. As NuoCAD replays every level from its copy on open, the replay cache (one
    replay per copy and values) carries the cost of a deep tree; A3b1 measures it on a fixture 32 levels deep.
66. **A linked design's extensions are listed apart in the host's `requires`,** as needed by the link (`{id, version,
    for: "<link step>"}`). Opening without one builds the link from its generated steps and says so; a value of the link
    that would rebuild that extension's steps keeps them as they are with a warning, as P1 does for an extension not
    installed. After Break Link the copied steps' extensions are the host's own. The `requires` header itself (schema 2,
    "Extension steps in the log") is not built yet: A3b builds the part of it this needs, or waits for it.
67. **A reference into a linked design names the step the link generates for the body, and qualifies the role by the
    step behind the link** *(changed by the owner, 2027-01-01)*: `{step: "<generated>", role: "<generated>:<inner
    step>:f6"}`, with A2's occurrence path where the link is placed twice. Its `decided.sources` key an inner import by
    the generated step and the import (`"<generated>/<inner import>": "<sha256>#<solid>"`), so that an update whose inner
    import reads another file can match that import's faces as A3a does (still to build).
    - **Before:** the reference named the link step itself (`{step: "<link>", role: "<inner step>:f6"}`).
    - **Why changed:** each linked body is a step of its own, as in an imported STEP assembly, so commands that take a
      body, its faces or its maker work on it as on any other, and a body the linked design holds twice has two names.
      One link step owning several bodies would need special handling in those commands. References survive an update
      either way, as long as the linked design keeps the body, the step and the role.
    - **Cost accepted:** when the linked design joins a body into another, the absorbed body's generated step goes, and
      what refers to its faces has to be picked again (read from the code; no test covers it yet).

### Parameters

`parameters.*` and `expr.evaluate` are milestone 3 and stay there. Two additions serve this plan:
an extension step's values may be expressions, and a replay may take parameter values from outside
(a link, a preview) without writing an entry.

#### Decisions (owner, 2026-12-20): step P1

Numbered 48 to 53, the block "Decision numbers reserved for open branches" keeps for this step.

The workshop-plate plan's step 5 (`docs/plans/2026-11-14-workshop-plate-slice.md`, `parameters.add` and
`parameters.change` with expressions) is this step; its oracle cases 85 and 86 (`width` 80 → 100, `bore1_d` 10 → 12)
are P1's acceptance.

48. **All 19 upstream commands are ported:** `parameters.add`, `.change`, `.rename`, `.delete`, `.list`, `.users`,
    `.graph`, `.comment`, `.favorite`, `.move`, `.group.create`, `.group.rename`, `.group.delete`, `.group.assign`,
    `.name_driven`, `.import`, `.export`, `.complete` and `expr.evaluate`.
49. **Which values take an expression:** every number in a registry command's params (extension steps,
    `file.insert_step`, the registry's reads), and the hand-written tools' main fields: the extrude's distances and
    tapers, a fillet's radius, a hole's sizes and depths, a thickness, a surface extrude's distance, and a sketch
    dimension's value. Sketch coordinates, sketch patterns, emboss and engrave offsets and canvas values stay numbers for
    now (solid patterns, step K5, take expressions).
50. **UI in P1:** the Parameters dialog (name, expression, value, unit, comment, favourite, groups), value boxes that take
    an expression, and a definition typed into any such box (`width = 80`, upstream #2916 and #4071), which makes the
    user parameter and leaves the box reading `width`.
51. **Names only where someone gives them.** Upstream names every feature input and sketch dimension `d1`, `d2`, …;
    NuoCAD lists only user parameters, text parameters and the driven dimensions someone named
    (`parameters.name_driven`). A deviation, in the ledger. Automatic names can come later without changing the log
    format: they would be stored names of step values.
52. **Text parameters are ported** (unit `text`, a text or a words expression such as `'STRIP-' + number(k, 0)`),
    although nothing in NuoCAD reads them yet; sketch text and part numbers (L5) will.
53. **`file.insert_step`'s placement waits for A1.** `matrix` stays refused until occurrences exist. Whichever of P1 and
    A1 lands second wires it as upstream has it: the placement of the new component's occurrence, its translation
    entries numbers or length expressions that follow their parameters. *(Built 2026-12-20 on P1's branch, which
    landed second; with `tolerance`.)*

#### How parameters live in the log

- **Each mutating `parameters.*` call is one `op` step,** as a design property step is (`document.metadata.set`): the
  call's params as checked, one undo step, no timeline row, not amendable (a new call changes the parameters again).
  Replay folds the parameter steps on the path into the parameter table **before any other step runs**, so a parameter
  is design-wide state as upstream's is: a change appended at the end re-evaluates a step anywhere before it. A step
  that no longer applies (its parameter deleted by an earlier step that an undo brought back) fails with upstream's
  reason, at its own place, and the table goes on without it.
- **A value holds the expression's text** (`Expr = number | string`, `spec/cad-api.ts`). Replay evaluates a step's
  expression values against the table and runs the step with the numbers, so the memo keys on what was built and a
  parameter edit rebuilds exactly the steps whose values moved. A value that does not evaluate (an unknown name, a
  cycle, a length where an angle belongs) fails its step with the evaluator's words.
- **Lengths in mm, angles in degrees, in every value and reply** (porting guide §5). An expression may name another
  unit (`1 in`, `30 deg`, `0.5 rad`), which is converted when it is evaluated; a bare number in a length is mm. A
  parameter's own unit is the unit its display value is shown in; `rad` and the length units other than mm stay
  rejected as a parameter's unit (guide §5: conversion is the client's), so a design reads the same everywhere.
- **A rename follows its users,** as upstream's: one unit of the rename step and an amend of every step whose values
  read the name, with the expression text rewritten and the step's recorded decisions kept, so nothing rebuilds and
  nothing binds by a name that is gone. Expressions of other parameters are rewritten by the rename step itself. A
  delete is refused while anything reads the parameter, naming the users.
- **A definition typed into a value** (`width = 80`) lands as one unit: the `parameters.add` (or, for a parameter that
  exists with that expression, nothing) and the step, whose value reads `width`. The result names it in `defined`, as
  upstream's.
- **Driven dimensions named by `parameters.name_driven`** are read-only parameters whose value is the dimension's
  measured value. Replay knows it only after its sketch solves, so an expression reading it is evaluated when its step
  runs, and refused (upstream `check_driven_timeline`) in a step before the sketch.
- **An extension step whose values read a parameter is regenerated in the unit of the change,** by difference
  (`rebuildExtension`), as any amend of it is. Its builder gets numbers, never expressions. With the extension missing,
  its steps keep the values they were built with and the change report says so.
- **A replay with values from outside** (a linked design's parameter values, A3; a preview while a value is dragged)
  applies a `parameters.change` to a copy of the log, as a preview does, and writes nothing. An extension step in that
  copy regenerates there.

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
  mass until bodies had materials (since 2026-12-27 `mass: true` gives it), and no item numbers (`CHANGELOG.md`, the ledger rows' notes). Filling a component's properties from a record waits for L1.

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

### Solid patterns (K5)

Asked for on 2026-12-25: "repeat a hole, pocket or boss by picking its faces, also on an imported part that has no
features" (upstream #32536, `8cad599d0c9`). NuoCAD had patterns of sketch curves only, so the pattern commands come
first. Read at `0b976da3bc2406ccde5b057f049805e1a13a8ab6`: `crates/engine/src/cmd/features.rs`
(`rectangular_pattern_input`, `circular_pattern_input`, `finish_pattern`, `face_pattern`),
`crates/doc/src/eval.rs` (`PatternRow`, `pattern_transforms`, `pattern_bodies`, `join_pattern_copies`),
`crates/doc/src/eval_pattern_faces.rs`, and `face_set_tool` in `crates/kernel/src/modelling.rs`.

**Slices.** Each lands with its dialog, its tests against upstream's values, a recorded session and its ledger row.

| Slice | What a user gets | What it adds |
|---|---|---|
| **Bodies** (built 2026-12-25) | `solid.pattern.rectangular` and `solid.pattern.circular` with `bodies`: a row, a grid or a ring of copies, joined on request | the place maths, bodies made several to a step, both dialogs |
| **Faces** (built 2026-12-25) | the same two commands with `faces`: the pocket, hole or boss that the picked faces close in, repeated on its body, on an imported part too | the kernel's tool from picked faces |
| **Features** (built 2026-12-25) | the same two commands with `features`: a cut, a boss or a hole repeated by the step that made it | each step's tool kept beside its result |

`solid.pattern.path` was built for agents on 2027-01-01 (no dialog yet). Left for later and listed in `TODOS.md`: patterns of
`components` and `occurrences`, `skip_members`, To Object (`reference1`, `reference2`).

**One step makes every copy.** A move that copies lands one step for each copy, because a body is known by the step that
made it. A pattern cannot: its count may be an expression, and a parameter edit adds no entries to the log. So a copy is
known by the pattern's step and its place, `<step>~3` for the third along direction 1 and `<step>~3.2` for the third along
direction 1 and the second along direction 2 (the original's own row carries no second number). A second source body adds
its own number, `<step>~3~2`, recorded when the step lands and kept when the list of bodies is edited.

**A reference to a copy's face keeps its meaning when the count changes.** It is `{step: <pattern>, role:
"<step>~3:top"}`: the place, never a position in a list. Another count along either direction, another spacing or a
skipped copy leaves every other place as it is. When its copy goes, the reference becomes the usual conflict (the step
that uses it says so and offers a rebind or a retract), and it resolves again when the count comes back. The faces that a
pattern of faces or features puts on a body are named `<body>:<step>~3:<the face's own name>`.

**How a copy of a pocket is made.** As upstream: the picked faces and the walls they need are closed into a solid, the
shape is moved without bending it, and each copy is cut from the body or joined to it by the one boolean everything else
uses. So a copy that runs over an edge is cut off there, and on a curved face a copy keeps the seed's shape. Around the
axis of a cylinder that is exact; elsewhere it is the seed's mouth, not one fitted to the new place. Upstream heals the
body without the faces and takes the difference. NuoCAD's OCCT build has no such operation
(`BRepAlgoAPI_Defeaturing` is not compiled in), so the kernel closes the mouth on the neighbour's own surface, which the
fillets already do for the openings they carry.

Three picks give more than upstream, whose answer looks like an accident of its healing: the floor of a pocket with an
island takes the island along; the wide wall of a counterbore takes the whole hole; the wall of a chamfered hole takes the
chamfer (upstream leaves a cone-shaped plug). Each says how many faces came along. A pattern of faces cannot itself be
copied by a later pattern of features, as upstream.

**How a feature is repeated.** Each step that joins, cuts, drills or rounds keeps what it did beside its result
(`Outcome.applied`): the tool bodies and which bodies they went to, a hole's spots and sizes, the middles of a blend's
edges. A pattern of features takes them in the order of the history, whatever order they were picked in, and does each at
every place before the next. A cut or a boss is the feature's tool moved, on every body it meets or on the ones the
feature names; an extrude through all reaches as far as it has to there; a hole is drilled afresh from the face at its
place. A blend goes on the edge found at the moved place, which is there only when the feature that made the edge is copied
too. A move made after a feature carries its copies along. Where a copied boss fills the original of a cut copied after it,
the part inside the boss is cut out again and nothing else, so what a later feature put into the cut stays. Checked against
upstream's command line on 720 random designs; the differences left are in `TODOS.md`.

**What a copy that fails says.** Upstream's words throughout. A copy of a cut that lies outside the body changes nothing
and is counted in a warning. A copy of a boss from picked faces that does not touch the body is refused by its number;
one from a feature lands, with a warning that the body is now in separate pieces. Faces that close nothing are refused with
what to pick instead. A pattern that cannot build leaves the design as it was.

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

### Appearances (AP1 to AP3)

*Written 2026-12-20 from upstream at `b01cd951` (decisions 58 to 60).* Upstream keeps a design's looks in a table beside
the timeline (`crates/doc/src/appearance.rs`): a look per body (by name), per face (by the face's persistent name, with
the point it was given at as a fallback) and per component (by id). None of it is a feature. A look is
`{name, color, opacity}` (sRGB bytes; `"Custom"` for a plain colour). What a face shows is the first look of face, body,
component and the body's physical material (`appearance.chain`); a colour the body was imported with shows where none
of the four has one. A body never given one is drawn in the theme's body colour.

*(2026-12-28, decisions 69 and 70: an imported mesh also shows the materials and images of its file; "Imported materials"
below.)*

**In NuoCAD's log.** A look given or cleared is a property step (as `document.metadata.set` and the intended contacts
are): an `op` entry that builds no geometry, has no row in the timeline, replays, undoes and saves with the rest, and
is refused by an amend. Its params are what the call sent, so a log reads like upstream's calls; what it bound is in its
`decided`:

- a body by the step that made it (its maker), so a rename keeps the look (`docs/design.md`, the owner's rule of
  2026-12-10 that references survive renames, over upstream's by-name keys);
- a face by `{step, role}`, the face as the step that last built its body names it, as a decal and a requirement name a
  face. Upstream's point is kept beside it for `appearance.list`, which reports it. A face a later step split shows the
  look on each piece that lies inside the face it was given to (upstream's "a slot cut across a painted top leaves both
  halves painted"); a face whose step is gone keeps its look unattached until it is back (upstream #23861), never
  jumping to a neighbour;
- a component by its id, the step id of its `component.create`.

A later step on the same target wins, as upstream's later entry does. A clear removes the target's own look.

**Commands** (upstream's contracts; `crates/engine/src/schema/appearance.rs`):

| Command | In NuoCAD |
|---|---|
| `appearance.assign` | the property step: `bodies`, `faces` (a point `[x, y, z]`, `{point, body}`, or NuoCAD's `{step, role}`, at most 10000), `body`, `components`, `appearance` (a library name), `color` (`"#rrggbb"` or `[r, g, b]`), `opacity`, `name`. `pbr` and the starter ids are refused (decision 60); a face name from upstream's `model.faces` is refused until NuoCAD has persistent face names |
| `appearance.paste` | `appearance.assign` with the look `appearance.copy` kept |
| `appearance.replace` | the property step over every override with the exact look `from` |
| `appearance.copy`, `appearance.pick_up` | reads of a target's resolved look; the copy is kept by the session, not the log |
| `appearance.chain`, `appearance.list`, `appearance.library` | reads; `library` answers the twenty plain looks |
| `appearance.paint`, `appearance.favorite` | the UI's paint tool and its favourites (a preference), no log entry |

**What a look reaches:**

- the viewport: each face in its look; a look under full opacity drawn see-through, its far side first, without writing
  depth (upstream's Glass class, without order-independent transparency);
- 3MF (`file.save_mesh`): upstream's `basematerials` (`displaycolor` `#RRGGBB`, `AA` when see-through), `pid`/`pindex` on
  a coloured object and `pid`/`p1` on the triangles of a face with its own look;
- STEP export (step X1, `file.export_step`): upstream's chain per body and per `ADVANCED_FACE`: `COLOUR_RGB` →
  `FILL_AREA_STYLE_COLOUR` → `FILL_AREA_STYLE` → `SURFACE_STYLE_FILL_AREA` (`SURFACE_STYLE_TRANSPARENT` when see-through)
  → `SURFACE_SIDE_STYLE` → `SURFACE_STYLE_USAGE(.BOTH.)` → `PRESENTATION_STYLE_ASSIGNMENT` → `STYLED_ITEM`, written by
  OpenCascade's `XCAFDoc_ColorTool` with colour mode on, each `COLOUR_RGB` named after its look (built 2026-12-20, AP3);
- STEP import (step X2, `file.insert_step`): the colours read from the text (decision 59) are the body's imported look,
  outside the four steps of the chain, as upstream's (built 2026-12-20, AP3).

Not taken: PBR (decision 60), the local libraries (`library.*`, decision 58), looks per configuration (NuoCAD has no
configurations), and the identification colours of `component.set_color` (another namespace).

### Imported materials

*Built 2026-12-28 as part of step E10 (decisions 69, 70 and 72).* `src/mesh/paint.ts` holds a mesh's paint: its materials, which
triangle has which, where each corner lies on the images, and colours per corner. The mesh carries it through the weld,
moves, mirrors and copies. The images stay in the `.glb` the design keeps and are read from there; nothing is stored twice.

- **Drawn** by the viewport (WebGL, `src/ui/viewport/materials.ts`), by the picture renderer that agents use without a
  browser (`src/view/render.ts`), and in the design's preview picture. `DesignViewer` and the chat's 3D view
  (`show_design`) draw imported materials in plain or mean colours, without texture images. WebP and AVIF images show in
  the app only; pictures made without a browser and 3MF exports show plain colours for them. A selected or hovered body
  keeps its images under the highlight. The cut face of a section has the mean colour of what is cut.
- **For agents:** `appearance.list` with a `body` answers its `materials` and whether they show (`materials_shown`).
- **3MF export** writes one mean colour per material. 3MF's own textures are not written.
- **glTF** also reads sparse accessors, normalised and quantised numbers, unlit and transmission materials, texture
  transforms, WebP and AVIF images (shown in the app only), bones, shape keys and instances. A primitive without places
  on its material's images shows the plain colour, with a warning. Animations are not played.
- **Not taken:** KTX2 (Basis) images, a second texture layout for part of a material's images, clearcoat, sheen, and
  OBJ's `.mtl` and 3MF's colours on import (`TODOS.md`).

### File formats

*Built 2026-12-28 as part of step E10 (decision 71).* An extension's definition may list `importers` (`FileImporter` in `nuocad/sdk`,
`src/formats/importer.ts`): a format id and title, the file extensions, `sniff` over the bytes, and `convert`, which is
given the file and a way to ask for files beside it, and returns a scene (`GlbScene`) or a finished `.glb`, warnings in
words, and the companion files it missed. It sees bytes only: no disk, no network.

- The runtime's requests `formats` and `file.convert` serve both the app and the MCP server; the result goes into
  the design by the ordinary `asset.add` and `file.insert_mesh`, whose `source` records the file's name, its format and
  the extension that read it.
- **Missing files:** the app offers "Add from Folder…"; the MCP server looks at the path the model names relative to its
  folder (`../` allowed), else by file name beside it or in a `textures/` subfolder, always inside the served directory
  (`nodeMeshReader`'s `beside`).
- **glTF in several files,** compressed glTF (Draco, meshopt) and a `.zip` of a model go the same way, in the core
  (`src/formats/gltf.ts`, `src/formats/convert.ts`).
- Later parts of the extension mechanism apply here as to any extension: loading one from a zip (E5) and its signature
  (E6). Until then an importer is registered in code (`registerExtension`), as Blender's is.

### Blender files

*Built 2026-12-28 as part of step E10.* `src/extensions/blender/`, the extension `com.nuocad.blender` that comes with NuoCAD, made
with nothing but `nuocad/sdk`. A `.blend` describes its own memory layout (SDNA), so fields are read by name in any
version. The block walk, the mesh layouts and Mirror are ported from upstream (`crates/io/src/blend/` at
`0b976da3bc24`), which reads subdivision cages of quads alone. No code of Blender's was used: it is under the GPL.

- **Read:** the meshes the file's scene shows, with their parents' placements, linked copies and collection instances,
  the scene's unit scale, compressed files (gzip and Zstandard); the modifiers Mirror, Array, Solidify and Subdivision
  Surface (an object whose own modifiers make it too large is subdivided less by itself while others keep their detail,
  copies made by Array stay unjoined with a warning when they have too many points, and a file over 5 million triangles
  is refused); materials built on Principled, Diffuse, Glossy, Glass, Emission and mixes of them; packed images and
  those beside the file, with TGA, TIFF (unpacked, fax, LZW, JPEG, Zip or PackBits; Zip and LZW unpacked by NuoCAD
  itself) and OpenEXR made into PNG (images over 8192 × 8192 pixels or with a damaged header are left out with a
  warning).
- **Named in a warning and left out:** other modifiers (Bevel, Boolean, Geometry Nodes, Armature…), curves, text and
  metaballs, objects of other `.blend` files, patterns Blender works out, constraints. The warning says what helps:
  apply the modifier, or export a `.glb`.
- **Planned, not built: an installed Blender converts what this reader leaves out.** Where Blender is on the computer
  (the desktop app, the MCP server, the bridge), it would run in the background and export a `.glb` with every modifier
  applied: `blender --background --factory-startup --disable-autoexec <file> --python-expr …`. Scripts inside the file
  stay off. The importer interface already allows a slow, asynchronous conversion. It was not built because no Blender
  was on the computer it was developed on, so it could not be tried.

### Materials of bodies

*Built 2026-12-27 from upstream at `0b976da3bc24`.* Use `material.assign` on bodies or on a component's own bodies.
Choose one of thirteen built-in materials or define one in the design (`material.create`, `material.edit`,
`material.delete`). A material needs a density. Its colour and engineering card are optional. A solid's mass is its
volume times the density, unless the body is given its own mass (`body.mass` with `mass`, since 2026-12-30).

- **The log** records each change as a property step. It creates no geometry or timeline row and cannot be amended.
  An assignment refers to the steps that created the body and the custom material, so renaming either is safe.
  Copies made by a pattern, Mirror or Move follow their source until assigned a material of their own. A joined
  copy inherits a material only if its sources agree. Split Body gives new pieces the material at the time of the split.
- **Default** clears an assignment. A solid without a material uses Default's density of 1.29 g/cm³. The app flags
  the estimate. Both `inspect.center_of_mass` and `assembly.bom` with `mass: true` list these bodies in
  `without_material`, even when the bill of materials shows a typed label.
- **Measure** (`inspect.measure`) reports each body's mass. A surface has no mass (`null`). **Center of Mass**
  (`inspect.center_of_mass`) counts every placement of each selected body, or of all bodies if none are selected.
  It includes reference parts, which the bill of materials omits.
- **Properties** (`component.properties`) measures a component at its first placement, or the whole design at all
  placements. Use `occurrence.properties` for one specific placement. Both omit reference parts within the assembly
  being measured, but include a reference part when you ask for it directly.
- **Include in Mass and Own Mass** (`body.mass`) excludes a body with `include: false` and restores it with
  `include: true`. Since 2026-12-30 (upstream #39806), `body.mass` also takes `mass` in kg for one body (`mass: null`
  clears it, for any bodies), and the Physical Material dialog has a field for it: the body keeps its material, look
  and geometric centre of mass, and weighs the given mass in `inspect.measure`, `inspect.center_of_mass`,
  `component.properties`, `occurrence.properties` and `assembly.bom`.
  Moves, body patterns, Paste New and, since 2026-12-30, mirrors copy the exclusion and given mass at the time they
  run; mirrors saved before that keep counting. Opening a solidcraft design brings given masses and exclusions over. As
  in solidcraft, additional pieces of a split, feature patterns and copies of several bodies joined together count by
  default. If you increase
  a pattern's count after excluding its bodies, NuoCAD replays the pattern before the exclusions and can count
  the new copy. Upstream excludes it.
- **The look** of a material is the last step of `appearance.chain`, after face, body and component.
- **The densities' source:** upstream's file names none. They are the usual handbook figures, and Titanium's 4.43 is the
  alloy Ti-6Al-4V's. They are good for an estimate; a part whose weight matters gets a material of its own.
- **The engineering card** records properties such as strength, stiffness and thermal values with a source for each.
  `material.properties.validate` checks consistency. `material.properties.directional` gives the stiffness along a
  direction in the card's axes. NuoCAD has no simulation solver. A density on the card is for comparison only.
- **The design's `material`** (`document.metadata.set`) is free text for the title block. A component's material
  label (`component.metadata.set`) takes precedence in the bill of materials. Neither label changes the mass.

Not taken: material libraries (`library.*`, decision 58), PBR values (decision 60), and moments of inertia, which the
kernel's build does not give. What is left is in `TODOS.md`, "Materials and mass".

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
| **Mass and density** | density beside the material, so mass can be computed | an inspector, a BOM | M: a material library and units | **Don't make them properties.** *(2026-12-27: mass and density came with `material.*`, on bodies.)* Material is text that names, not weighs. Mass belongs to a material library and to upstream's mass per occurrence (after A1, a component placed several times) |

The owner decides which rows to build. Recommended for a first round: the two dates and the SPDX suggestions, about
one S each. The copyright notice goes into the license property's text (owner, 2026-12-17), which takes text of
any length, a whole licence text included (upstream stops every property at 4096 bytes; NuoCAD dropped that limit, and
only the 256 KiB of all the properties together bounds it). `partnumber` follows C1, and the STEP mapping follows
the STEP export.

## Steps

Each step lands with its tests and, where it adds or changes a command, a recorded session
(`tests/sessions/`). Sizes are relative agent effort. "Milestone" is the porting guide's roadmap
(§16): 1 is the sketcher, 2 solids, 3 parameters and the timeline, 4 files. K1 to K5 are units of
milestone 2 and P1 is milestone 3; decision 17 keeps them in that order.

| Step | What | Waits for | Size |
|---|---|---|---|
| **S1** | Spline curves in the sketcher: `sketch.spline.fit_point`, `sketch.spline.control_point`, in the model, the solver, the profile finder and the kernel's profile segments. **Done** 2026-11-18: the solver holds a spline's points, not a fit spline's curve (planegcs has no natural cubic) | nothing | M |
| **K1** | Loft: the kernel operation with a ruled or smooth skin and apex ends, upstream's `solid.loft`, and the point-list loft. The kernel operation and upstream's `solid.loft` are **done** 2026-12-20 with slice T3 of `docs/plans/2026-12-07-surfaces.md` (ruled between two sections, smooth through three or more, a sketch point as an apex; `surface.loft` beside it); the point-list loft is open | milestone 1 | M |
| **K2** | `solid.mirror`. **Done** 2026-12-22 for bodies (a new body or joined to its own; origin planes, a typed plane, a flat face), with `solid.move`; mirroring in a construction plane is **done** 2026-12-27; mirroring features is open (`TODOS.md`, "Moving and mirroring bodies") | milestone 1 | S |
| **K3** | `solid.revolve`, `solid.combine` (join, cut, intersect), with roles for the edges a combine makes. The combine is **done** 2026-12-13 (#45), with `solid.extrude`'s join, cut and intersect; `solid.revolve` is **done** 2026-12-20 with slice T3 of `docs/plans/2026-12-07-surfaces.md` | milestone 1 | M |
| **K4** | `solid.hole`: simple, counterbore and countersink; a clearance hole by ISO 273 with a counterbore for a named screw head; a tapped hole with the tap maker's tabulated drill, its thread listed and not modelled — **built 2026-12-18** (`reconciled` at `b01cd951`; simple/drilled/counterbore/countersink, ISO 273 M1.6–M64 + ISO 4762/7380-1/10642 heads, cosmetic tapped threads, sketch-point placement, Hole dialog & toolbar, oracle cases 18 & 57 + 55 analytic) | milestone 1 | M |
| **K5** | Solid patterns: `solid.pattern.rectangular` and `solid.pattern.circular` ("Solid patterns (K5)" under "Design"), in three slices: bodies, then the picked faces of a pocket, hole or boss, then features — **built 2026-12-25** | K3, K4 | L |
| **E1** | Packaging: the three entries, real dependency declarations, a build that emits, a version, and a published built package (JavaScript, type declarations and the worker; the WASM files come from the peer packages) that an npm project installs without bun or TypeScript 7. **Done** 2026-11-22 (`docs/library.md`): the worker is a fourth entry, `nuocad/worker`; the first release, `v0.1.0`, was tagged 2026-12-20; between releases a host installs a tarball packed from a checkout | nothing | S |
| **E2** | The step registry (one registry with the agent plan's `CommandDef`), with an extension's reads and external commands beside its steps; `defineCommand` and the schema builder exported from `nuocad/sdk`; schema 2 (`requires`, `owner`, units, `release`); the loader's extension path; `batch`. **Partly done** 2026-11-23 (`docs/plans/2026-11-22-mcp-library.md`, "Built so far"): the registry with `registerExtension`, reads and external commands, `defineCommand` in `nuocad/sdk`, `owner` and units in the log, the loader accepting a registered extension's steps, `batch`. Open: `requires`, `release`, opening without the extension | E1 | M |
| **C1** | Components (decision 24): the ledger's scope widened to the component tree; `component` on every `op` entry, the root left out; `component.create` minting the component's id; the active component; steps, bodies and sketches scoped to their component and drawn in its frame; moving features and bodies between components; the browser tree. Every component sits once at its parent's origin until A1. **Done** 2026-12-18 (`CHANGELOG.md`): all ten component tree commands (`component.create`, `.activate`, `.activate.parent`, `.list`, `.rename`, `.delete`, `.from_bodies`, `.move_features`, `.move_bodies`, `.properties`) ported at `b01cd9515700`, extension `component: "own" | "active"` supported, browser component tree scoped per component, pre-C1 logs open as all-root unchanged | nothing | L |
| **E3** | The builder contract, the builder worker, regeneration by difference, the lock, registration by an embedding app; an extension step as a `CommandDef` whose `build` is its builder, its reads run with the builders, and its change report listing which values changed; an extension step that makes a part owning a component of its own. **Partly done** 2026-11-23 and 2026-12-18: the builder contract, regeneration by difference, the lock on owned steps, registration in code, `changed.values`, and the owned component (`component: "own" | "active"`). Open: the builder worker (builders and reads run in the runtime's process) | E2, C1 | M |
| **E4** | The wing: Studio's wing builder as a registered extension generating one half in a component of its own, its result checked against Studio's numeric references. Built in Studio's repository; the mirrored half is that component mirrored by `component.mirror` (A1, decision 46) | E3, K1 | M |
| **E5** | The zip loader, the manifest, the two version rules, "without the extension" in the UI | E3 | M |
| **E6** | Signing and the install review | E5 | S |
| **E7** | The SDK's UI: generated dialogs, context-menu entries that trigger an action of the extension on the selected step, part or assembly, widgets as data, canvases of the extension's own | E3 | L |
| **E8** | Read-only viewport built as `nuocad/viewer` (2026-12-22, “Reusable components for embedding apps”). Embedding editing tools still depends on the choice of app shell | E7 | L |
| **E9** | Scripts: the script as a user extension inside the file, the type stripper, the editor | E5 | M |
| **E10** | File formats as extensions, imported materials, Blender files. **Done** 2026-12-28 (`CHANGELOG.md`; decisions 69 to 72; "Imported materials", "File formats", "Blender files" under "Design"): `importers` in an extension's definition, `formats` and `file.convert`; the Blender extension; a mesh's materials and images in the viewport, pictures, `appearance.list` and 3MF; glTF in several files, Draco, meshopt, zips. Tests: `tests/formats.test.ts`, `tests/blender-import.test.ts`, `tests/mesh-paint.test.ts`, session `tests/sessions/mesh-materials`. Left: conversion by an installed Blender | E2, M3 | L |
| **M1** | Rename `BodyMesh` to `Tessellation`; `tessellate` takes a purpose. **Done** 2026-11-23: `tessellate(body, purpose, tolerance?)` with `display` and `print`; a print tessellation (`PrintTessellation`: positions, indices and face ranges only) is welded (`src/kernel/tessellation.ts`) and refused when it is not closed, is empty, or its weld gap passes the tolerance (a body far from the origin); `edgeDefects` is the closed-mesh rule M2's kind check can take | nothing | S |
| **M2** | `MeshBody` and `MeshSurface`: the stored form, the kind check, display, picking, measure for a `MeshBody`, the refusals. **Done** 2026-12-20 (`CHANGELOG.md`): `src/mesh/` (`TriMesh`, the weld, orientation, defects, display regions split at a 30° crease) and `src/kernel/meshbody.ts`; measure counts triangles as faces and distinct sides as edges, volume only when closed; a picked face selects the body and a tool that wants a face refuses it in upstream's words; fillet, booleans, thicken, sketch on face and distance refuse a mesh body. Clearance and interference with a mesh body come back unchecked (the distance refuses it) | M1 | M |
| **M3** | Mesh import with unit, gap and the original kept; the dialog's preview. **Done** 2026-12-20 (`CHANGELOG.md`): the readers (STL, OBJ, PLY, 3MF, glTF, GLB; `src/mesh/read/`) and the import pipeline (`src/mesh/import.ts`); `file.insert_mesh`, an owner step as `file.insert_step` is, with one locked `file.import_mesh` step per mesh in a component of its own, the file a design asset read again on every replay (decision 42); `units` required for STL, OBJ and PLY and overriding the unit a 3MF or glTF states (decision 45), `gap` required (decision 14), `up` for glTF; the app's Insert Mesh dialog with its per-mesh preview; the MCP server reads a file path; `mesh.convert` (the faceted solid, decision 44) from the app's face menu (Convert Mesh) or an agent. Open (`TODOS.md`): reconstruct and repair, OpenUSD, the app's Edit Feature on an import; agents have no read for the dialog's preview (an agent inserts, reads the steps' warnings and undoes) | M2 | M |
| **M4** | Mesh export (`file.save_mesh`) from the print `Tessellation`. **Done** 2026-12-16 for STL and 3MF (`CHANGELOG.md`): a read like `sketch.export_dxf` (no log entry, refused while a step fails, conflicts or is skipped, the bytes returned for the app to save); binary or ASCII STL, or 3MF with one object per body; upstream's quality chords or a chord in mm; the output unit named (STL has none; a 3MF says it in `<model unit>`); a body that is not closed refused with upstream's warning as the reason; the app's Save As Mesh dialog with a live triangle count and size, one file or one per body (a zip), its last settings kept in the preferences; each saved file recorded in the project's `evidence.jsonl` with its SHA-256 and log revision. 2026-12-17: a 3MF's Title, Designer, Description and LicenseTerms come from the design properties (`document.metadata.set`), as upstream's; more metadata is weighed in "Design properties in exports" above. 2026-12-18: those metadata texts and the object names read back as written (CR, and an attribute's tab and LF, as character references), characters XML cannot hold written as U+FFFD and invisible ones left out (`src/ops/unicode.ts`), each change named in the result's `warnings`; a deliberate deviation from upstream's `esc`. 2026-12-20: the MCP host writes the file (a `path` through the file tool, with an export record), and Also save as (`also_export`) writes STL and 3MF beside the design from the MCP server's `file.save` and the app's Save (decisions 39 to 41; "Exports written to files" above). 2026-12-20: a 3MF's CreationDate and ModificationDate from the log and each object's `partnumber` (owner's decisions in "Design properties in exports"). Open: `3mf-tagged`, 3MF objects with parts (after C1), upstream's per-format `file.export_stl` and `file.export_3mf`, `lay_on_print_faces` | M1 | S |
| **M5** | Mesh bodies in STEP: a STEP file's tessellated bodies (AP242 `TESSELLATED_SOLID`, `TESSELLATED_SHELL`, `TRIANGULATED_FACE`, read by OCCT with `read.step.tessellated`) imported as mesh bodies by `file.insert_step`; a mesh body exported by `file.export_step` as tessellated geometry beside the B-rep solids (upstream skips mesh bodies); `mesh.convert` as far as the faceted solid and `file.stl_to_step` (decision 44). Checked 2026-12-20 in replicad-opencascadejs 1.2.1: both `read.step.tessellated` and `write.step.tessellated` work, and a mesh reaches the writer as a solid of faces that hold only triangles, read back from a small tessellated STEP that NuoCAD writes (`BRep_Builder`, which makes such a face directly, is not bound). Both statics are on by default (`read.step.tessellated` 1, `write.step.tessellated` 2), so a STEP file's tessellated bodies already reach `readStep` as faces with no surface: M5 must turn them into mesh bodies rather than name their faces. The mesh to shape and back (`meshShape`, `triangulatedMesh` in `src/kernel/replicad.ts`, `src/mesh/step.ts`) is built and tested. **Done** 2026-12-20 (`CHANGELOG.md`): `readStep` turns a tessellated solid or shell into a mesh body or surface named from the file, `writeStep` writes a mesh body as `TESSELLATED_SOLID` (a mesh surface as `TESSELLATED_SHELL`) beside the B-rep solids, and `file.stl_to_step` is a read as `file.export_step` is (the STL an asset, the STEP text returned; `units` required, decision 45). Open: an app command for `file.stl_to_step` (`TODOS.md`) | M3, the STEP import and export (X1, X2) | M |
| **V1** | Results and overlays: stored results with their input hash and the stale mark, the three overlay kinds drawn from data, the results list | M2, E3 | M |
| **A1** | Occurrences: the ledger's scope widened to placements, a component placed once or several times, rigid placement and mirrored placement, copies (Paste vs Paste New), grounding, occurrences in the browser tree. **Done** 2026-12-20 ("Occurrences (A1)", `CHANGELOG.md`): `occurrence.copy`, `.move`, `.ground`, `.reparent`, `.properties`, `component.paste_new` and `component.mirror` ported at `b01cd9515700`, mirroring as upstream's `component.mirror` (decision 46), moves as amends (decision 47), placements drawn and exported in the world, a Placements folder and Move dialog in the browser | C1 | L |
| **A2** | References across components, with their conflicts, and each occurrence's resolved transform in the log. Built 2026-12-20 in #78 (decision 61): reads, named writes, `component.move_features`, `component.delete` by reference counting and the STEP case first, then the frame mapping, the occurrence path and the frames recorded at the pick, as upstream ("Frames, as upstream at `b01cd951`"; what it leaves: `TODOS.md`). Designed 2026-12-20 ("References across components (A2)", decisions 61 to 63): C1's refusals lifted for reads and named writes; the occurrence path where a component is placed twice; the reading step's captured frame; `component.move_features` no longer refused for a split reference; `component.delete` by reference counting with a warning; the STEP bracket case with its test and session, and the "activate the import's component" workaround removed | A1 | M |
| **A3a** | Linked STEP files ("Linked files (A3)"): `file.insert_step` `link` (the record the MCP server and the app write), `component.links`, `component.update_links`, `component.relink` for a STEP link, `component.break_link`; parts, placements, bodies (mesh bodies too) and faces matched whenever an import's file changes, a placement the user moved kept where it is, the stale references rebound by `resolution` entries and requirements amended in one unit by `component.apply_link_update` (decision 55; `TODOS.md` "STEP: carry references across a changed file"); the badges, the notice on open, the Update Links dialog and its report (decision 56); the copy kept when the file is gone (decision 57); part properties read again from the new file; file handles in the browser. Planned 2026-12-20, built after A1 and P1 are merged (decision 54); A1 merged 2026-12-20 (#80), so assemblies are planned for | X2, A1; P1 by decision 54 | M |
| **A3b** | Linked designs with parameter values: `component.insert_design` of a `.nuocad`, replayed from its copy with the link's values and written to nothing, placed as an occurrence; `component.set_link_parameters`; Update Links, Relink and Break Link for a design. Planned in full 2026-12-20 ("Linked designs (A3b)": steps A3b1 and A3b2; decisions 64 to 67 decided) | A1, P1, A2, A3a | M |
| **X1** | STEP export (`file.export_step`), upstream's flat structure: one product named after the file, each body a named solid (a surface body a named surface model), AP242 in millimetres, the header from the design properties (author, organization, description) with an empty time stamp so the same design gives the same bytes, characters past ASCII as the standard's escapes. A read like `file.save_mesh` (the text returned for the app to save, File › Export STEP…, an evidence record per saved file), refused while a step does not build or a requirement is not met. **Done** 2026-12-20 (`CHANGELOG.md`). 2026-12-20: the product's part number, description and revision and the header's time stamp ("Design properties in exports"); assemblies, `structure: products` and `instance_suffix` built 2026-12-20 ("STEP assemblies (after A1)"). Open: face names, materials (colours: AP3), the provenance stamp (waits for `file.verify_export`) | nothing | S |
| **X2** | STEP import (`file.insert_step`), owner decisions 2026-12-20: **one body per solid**, each a step of its own (`file.import_body`, NuoCAD's own) that the import owns and locks as an extension step owns its steps (E3), in a component of the import's own named after the file; an imported body's faces named `f1`, `f2`… in the file's order and its edges and corners by their faces, and **later steps may reference them** (a sketch on a face, a fillet on an edge); each such reference records the file it was picked on (its sha256 and solid), so an amend of the import to another file asks again for it as a conflict. The file is a design asset (`assets/<sha256>.step`) saved in the project, so the design replays from the same bytes; names as upstream's `names: auto`; `up: y` for a Y-up file; `body_index` for one body; the MCP server reads a file path, the app's Insert STEP picks a file. **Done** 2026-12-20 (`CHANGELOG.md`). 2026-12-20: the import's component takes the file's top product's part number, description and revision ("Design properties in exports"); an assembly's product structure (nested components, a repeated part placed several times, `flatten`) built 2026-12-20 ("STEP assemblies (after A1)"). Open: `names` other than auto, IGES (OCCT's reader in NuoCAD's build reads STEP only), opening a STEP file as a new design (`doc.open`) | E3, C1 | M |
| **P1** | `parameters.*`, `expr.evaluate` and the `ExpressionEvaluator` seam (milestone 3); expressions in extension values; replay with values from outside. Scoped 2026-12-20 (decisions 48 to 53, "Parameters"): all 19 upstream commands, text parameters, expressions in registry values and the main tools' fields, the Parameters dialog and definitions typed into a value; `file.insert_step`'s `matrix` with A1. **Built** 2026-12-20, with `file.insert_step`'s `body_index` taking an expression once X2 merged and its `matrix` and `tolerance` once A1 merged (CHANGELOG "parameters and expressions"; what it left: TODOS "Parameters: what the 2026-12-20 port (step P1) left") | milestone 2 | L |
| **L1** | A library as an extension: kinds, with the interfaces they declare, and records in the manifest and `library/`, a library without code, records checked on load; a kind made by the library's builder or from a record's body file; the reads `partlib.kinds` and `partlib.records` and the library browser; inserting a part as an extension step that holds the record and owns a placed component | E5, A1 | M |
| **L2** | Interfaces: `partlib.interface`, the five types, a part placed by its fixed interface, interface values named in expressions and read by builders wherever the part's step stands, dependents regenerated in the unit of the change, the cycle refusal; a swap as an amend that keeps the fixed interface in place; `partlib.mate` and its owned holes | L1, K4, P1, A2 | L |
| **L3** | Entries made from designs: NuoCAD's builder for a kind whose body is a design with parameters; assembly entries with slots, inner parts as owned steps of their own libraries, interfaces passed outward, poses, the libraries an entry uses, a slot whose library is missing; `partlib.save_entry` and the user's library | L2 | L |
| **L4** | NuoCAD's general libraries, fasteners first: upstream's families and tables as records, the screw families as records of one kind with the head form a value (decision 36), `parts.library`, `parts.insert`, `parts.resize` and `parts.seats` answered from them, and `partlib.fasten`, the choice of fasteners for a mated interface | L2 | M |
| **L5** | The bill of materials: `assembly.bom`, `component.metadata` and `component.metadata.set`, with a record's part number and description as its component's metadata. **Done** 2026-12-20 without the records (`CHANGELOG.md`): a component's part properties (part number, description, revision, material, finish, bom_type, bom_quantity, virtual, free properties) as log steps; `component.create` takes `bom_quantity` and `virtual`; the bill of materials with upstream's rules (views flat, top and all; grouping by part number or definition; children; purchased contents; quantities in pieces or a length) as JSON or CSV text. Open: a record's part number and description as its component's metadata (needs L1), occurrence bom types and counts per placement (A1), mass (body materials), item numbers (`assembly.bom.renumber`, `assembly.bom.item.set`), `part_number_expression` (parameters), `name_split` (drawings), a Part Properties dialog and a Bill of Materials window in the app | C1 (the records: L1) | S |
| **L6** | A read that drives one dimension of a sketch through a range and answers where the sketch stops solving, with a four-bar and an over-centre retract as fixtures (decision 37). **Done** 2026-12-18 (`sketch.sweep`, NuoCAD's own registry read in `src/ops/commands/sketch.sweep.ts`, solver in `src/sketch/sweep.ts`): drives one driving dimension on a copy through `[from, to]` by `step` or `steps`, continuing each sample from the last solution, with adaptive step-halving refinement (`refine`) near failures and dead-zone re-entries, reporting per-sample status and named point paths, solvable sub-ranges, `stopped_at`, `first_failure` and `refinements`; checks the 2D linkage only (no collision detection or 3D motion). Verified against closed-form four-bar and over-centre retract geometry (`tests/sketch-sweep.test.ts`, session `sketch-sweep`) | nothing | S |
| **AP1** | Appearances (decisions 58 to 60, "Appearances"): the ledger's scope widened by `appearance.*`; `appearance.assign`, `.paste` and `.replace` as property steps binding bodies by maker, faces by `{step, role}` and components by id; the reads `.chain`, `.list`, `.library`, `.copy`, `.pick_up`; the viewport drawing each face's look, see-through ones too; the Appearance dialog and the paint tool. **Done** 2026-12-20 (`CHANGELOG.md`): the ten `appearance.*` ids, the viewport's looks, the Appearance dialog (SOLID › MODIFY, A: Bodies or Faces, a library look or a colour and opacity, Remove Override); left for later: the paint tool and the pick-up tool in the viewport (their reads answer), and favourites kept between sessions | C1 | M |
| **AP2** | Colours in mesh exports: 3MF `basematerials` with `pid`/`pindex` and per-face `p1`, as upstream's. **Done** 2026-12-20: `file.save_mesh`'s 3MF; an STL carries none | AP1, M4 | S |
| **AP3** | STEP colours both ways: `file.export_step` writes each body's and face's look (colour mode on); `file.insert_step` reads the file's colours from its text (decision 59) as the body's imported look. **Done** 2026-12-20 (`CHANGELOG.md`): the looks exported with their names and opacity (OCCT given linear colours, so the file holds the looks' sRGB values); the import's colours read from `STYLED_ITEM` chains, a face by its place in the solid's shells, shown as a fallback outside the chain and carried through later steps by face role; `appearance.list` source `imported`. Left: a file whose face list the kernel's reader heals to another face count comes in without face colours; layers and materials | AP1, X1, X2 | M |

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
- A STEP file is inserted linked into a design that has a second body. On the imported body: a sketch on one face, a
  fillet on one edge, a second sketch on a third face with a pocket cut from it, and a clearance requirement between a
  fourth face and the second body. The file is revised: its faces reordered, the hole the fillet rounds moved, the
  third face removed. Update Links keeps the first sketch on its face, the fillet on its edge and the requirement on
  its face, and reports the moved face; the second sketch is a conflict resolved by a pick, its pocket skipped until
  then; one undo takes it all back. A second revision updates the same references again (A3a).
- A STEP assembly with a part placed twice is inserted linked, and one placement is moved. The file is written again
  with its entities renumbered, its solids in another order and a part added: Update Links keeps every part,
  placement and body as the same steps, the moved placement where the user put it and the other where the file now
  puts it, brings the new part in, and reports each (A3a).
- The linked file is moved to another folder: the design opens and builds from its copy, the link shows Missing, and
  Relink to the file's new place reads it in again (A3a).
- One landing-gear design is linked into two aircraft with different leg lengths, and a change to the gear design
  reaches both on Update Links (A3b).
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
  the blunt-end rule Studio uses. *(Resolved 2026-12-30: NuoCAD's kernel module starts a fresh
  instance after a trap and rebuilds each open design from its log, so a trap no longer stops every
  build or needs a supervisor; only an operation that hangs still does.)*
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
- **A geometric match that is wrong** (A3a). The moved tier can rebind a reference to a face that only
  resembles the old one: one of two side walls of a pocket that was resized, one of a mirrored pair. The guards are a best candidate
  clearly ahead of the second, neighbours that must agree, ambiguous faces left as conflicts, and a report that lists
  every reference on a moved face. A3a's fixtures cover a reordered file, a moved hole, a mirrored pair of faces, two
  faces with the same descriptor, a face split in two, a surface body, a mesh body, and an assembly written again with
  its entities renumbered.
- **Every revision of a linked file stays in the project** (A3a). Each update adds an asset, and the old one stays
  while the log names it, which undo needs. A large STEP file updated often grows the project toward its limits
  (`src/project/container.ts`): 256 MiB for one part and for the zipped project file, 512 MiB for its parts
  together before compression. Past one, saving refuses with the limit it hit, and the design stays open unsaved.
  `asset.drop` lets go only of an asset no log entry names, so a compaction of old revisions is not planned; the
  update's report warns as the project nears a limit.
- **Paths in a shared file** (A3a). A link's absolute path names folders of the owner's disk, as upstream's does.
  The relative path beside it lets a moved project folder keep its links, but the absolute one stays in the file.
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
- **A tapping drill read from the body's material.** Bodies have materials since 2026-12-27 ("Materials of bodies" under
  "Appearances"); the drill waits for the mating step (L2).
- **Parts downloaded from suppliers,** and a kind that extends another kind.
- **`mesh.convert` beyond the faceted solid** (decision 44): upstream's recognised cylinders and planar shoulders,
  its `reconstruct` method and `repair`.
- **Finer face names for lofts,** beyond `start`, `end` and `skin`.
- **Animated overlays, slices and volumes** of results, beyond the three overlay kinds of V1.
- **Incremental replay** and the kernel supervisor, which are their own `TODOS.md` items and
  become more pressing here.
