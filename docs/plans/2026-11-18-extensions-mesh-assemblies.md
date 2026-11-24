# Plan: extensions, mesh bodies and assemblies (NuoCAD as the base of Wingwright Studio)

Written 2026-11-18 from the code of PR #14 (construction replay), merged into `main` as `c3a43e5`;
this plan builds on its project file and log loader. Studio's side was read at `e76948d`. Status:
planned; S1 (spline curves) built 2026-11-18, with ellipses and Curvature (`CHANGELOG.md`), E1 (packaging) built
2026-11-22 (`docs/library.md`), M1 (`Tessellation`, `tessellate` with a purpose) built 2026-11-23, the rest not built. Three of its parts are port units seen in one picture: solids (milestone 2
of the porting guide's roadmap, §16), parameters (milestone 3) and upstream's components, which
are outside the ledger's scope today. The rest is NuoCAD's own.

The companion plan is `docs/studio-on-nuocad-plan.md` in `ungerik/WingwrightStudio`. Its steps
name the steps of this plan they wait for; "What Studio waits for" below is the same dependency
seen from here. A change to a step id or to a contract in "Design" here is a change to that plan
too.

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

To carry an aircraft, NuoCAD also needs three things it lacks: triangle meshes as a primitive,
assemblies, and parameters.

## What exists today

- **Five kernel operations** (`GeometryKernel`, `src/kernel/types.ts`): extrude, fillet, measure,
  topology, tessellate. No loft, revolve, mirror or boolean.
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
- **No parameters and no assemblies.** `parameters.*` and `expr.evaluate` are `not_started`.
  `docs/design.md` lists assemblies under "not in v1" and how assemblies reference across parts as
  open question 2. The ledger's scope holds none of upstream's `component.*` (32 commands at the
  pin), `occurrence.*` (7), `joint.*` (19) or `assembly.*` (4).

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
- **How much of upstream's assembly vocabulary to take.** Recommended: widen the ledger's scope to
  `component.*` and `occurrence.*` first (components, their placements, grounding), with rigid
  placement only, mirrored or not (decision 23). `joint.*` and `assembly.constraint.*` follow when
  a hinge or a tilt mechanism needs them.
- **The stored form of a mesh.** Recommended: one binary asset per mesh with every vertex once and
  triangles indexing them; the format chosen in M2.

## What solidcraft has

| Upstream | What it does | Against this plan |
|---|---|---|
| `plugin.inspect`, `plugin.install`, `plugin.list`, `plugin.remove`, `plugin.run` | installs a plugin zip after a reviewed dry run, pinned by an approval hash over manifest and component; a run executes a native Wasm component as one undo step with declared effects, input schemas and a memory limit | the install and review flow and the manifest are worth following (E5, E6). A plugin run is a one-off edit: it owns no steps afterwards, brings no UI and stores no data of its own |
| `component.*`, `occurrence.*`, `joint.*`, `assembly.*` | components inside one design, each placed once or several times; joints; a bill of materials; mass per occurrence | the vocabulary for A1 and A2. Outside the ledger's scope today |
| `component.insert_design`, `component.update_links` | a component linked to another design file, with a `configuration` row | the base for parts used in several designs (A3) |
| `file.insert_mesh`, `file.save_mesh`, `mesh.convert` | mesh bodies from .3mf, .stl, .obj, .ply, .glb and .gltf; export; a closed mesh rebuilt as a solid | M3 and M4. Upstream defaults the unit to mm and keeps "the millimetre mesh and not the unit"; decision 14 departs from both |
| `solid.loft`, `solid.mirror`, `sketch.spline.fit_point`, `sketch.spline.control_point` | loft through 2 to 50 sketch sections with optional rails; mirror; splines through 2 to 500 points | K1, K2 and S1. Upstream's loft has no choice between a ruled and a smooth skin, which Studio uses |
| `parameters.*`, `expr.evaluate` | named parameters with units and expressions in step values | P1 |

## Design

### An extension

```
extension.json     id, version (semver), the SDK range it needs, the commands it adds with their
                   schemas and effects (steps, reads, external commands), its UI entries, the
                   file extension it saves with
builder.js         values in, NuoCAD steps out; the extension's reads
ui.js              the extension's screens and widgets (optional)
assets/…           airfoil catalogues, icons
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
in `docs/plans/2026-11-22-mcp-library.md`, "What an embedding app needs" (added 2026-11-22 for
Studio's MCP step).

### The builder

A builder is a pure function: the step's values and what the step refers to go in, a list of
NuoCAD steps comes out as data, each with a **local name** that is stable across runs
(`section-3`, `skin`). The same values give the same list. A builder may read named values and
measures of the steps its step refers to; it writes nothing.

What it may return, best first (decision 7):

1. native steps (sketches, lofts, extrudes, booleans);
2. one step holding a mesh.

### Extension steps in the log (schema 2)

- **The header gains `requires`:** the extensions the file uses, each with its id and the version
  that last wrote it.
- **An extension step is an `op` entry** whose command is the extension's and whose params are the
  step's values. It builds nothing itself. Its `decided` records the extension version and a hash
  of the steps it generated.
- **A generated step is an ordinary `op` entry with `owner`,** the extension step's id. Its own
  step id is derived from the owner's id and the local name, so a later step that refers to it
  keeps its reference when the extension step is amended.
- **A change to the values regenerates by difference:** the builder's new list is compared with
  the owned steps by local name. A changed step gets an `amend`, a new one an `op`, a vanished one
  a `retract`; an unchanged one writes nothing. The entries form one unit (see "Open").
- **Owned steps are locked.** An `amend` or `retract` of one is refused unless it comes with its
  owner's regeneration.
- **`release`, a new entry kind,** takes the owned steps of one extension step out of its hold
  (decision 6). Undo brings the hold back, as for every entry.
- **Opening never runs a builder.** Replay builds the generated steps as it builds any step, so a
  file opens the same with or without the extension and under any version of it. A builder runs
  when its step is created or amended.
- **The loader** accepts an `op` whose command belongs to an extension in `requires`, loaded or
  not, and still refuses any other unknown command.

### Without the extension

The owned steps are shown as what they are, under a warning naming the extension and the version
in `requires`. They stay locked: the design can be viewed, measured, exported and built upon. The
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
npm install https://github.com/ungerik/nuocad/releases/download/vX.Y.Z/nuocad-X.Y.Z.tgz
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
- **The original file stays in the project as an asset** beside the welded mesh, so unit or gap
  can be amended and the import run again. An amend that renumbers vertices raises a conflict on
  every later step that names vertices.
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
  streamlines, a wake); arrows (forces, velocities). Each is placed in the frame of a step, or of
  an occurrence once A1 exists, so it moves with the part. The mesh is the result's own (a
  solver's panel mesh), not NuoCAD's faces, so no mapping from result to geometry is needed.
  Later, not planned here: animation along polylines, slices, volumes.
- **The UI** lists the results of a design, each with its visibility, its opacity, the range of its
  colour map and the stale mark. Selecting a value shows it with its unit.
- **Without the extension** results and overlays show as they do with it. Only recomputing needs
  the extension.
- **The SDK** writes a result as data in one call, with the index entry and the arrays. An
  extension draws nothing itself, as with widgets.

### Assemblies

- **A component is a scope inside one design:** every entry belongs to a component, and a
  component is placed in its parent once or several times (occurrences), as upstream has it. The
  log stays one history.
- **A reference across components** names the placement path with the entity:
  `(path, stepId, role)`. When the component or the step is gone the reference is a conflict, as
  any reference that stops resolving is today.
- **Placement is rigid, or rigid plus a mirror across a principal plane of the root** (decision
  23). A mirrored occurrence flips orientation, so its faces are reversed for display, measure and
  print output. References into a mirrored occurrence name the occurrence, so left and right stay
  apart. A hinge is a joint and comes later.
- **Every occurrence's resolved transform is in the log:** its placement in world coordinates
  after any reference across components is resolved, reflection included. A change that moves an
  occurrence, a change to the parent geometry it is attached to included, writes the new transform
  in the same unit as that change. A reader that folds the log without OCCT (an analysis export, a
  Python sidecar) sees where every component is. Recommended: the placement entry's `decided`,
  refreshed by an `amend` in the change's unit. Replay checks the stored transform against the one
  it resolves and raises a conflict when they disagree.
- **A design linked into another** (`component.insert_design`) is how one part is used in several
  designs. With parameters (P1) the link carries values for the linked design's parameters, which
  is how one landing-gear design gives every aircraft its own leg length. A linked design is
  replayed with those values and written to nothing.

### Parameters

`parameters.*` and `expr.evaluate` are milestone 3 and stay there. Two additions serve this plan:
an extension step's values may be expressions, and a replay may take parameter values from outside
(a link, a preview) without writing an entry.

### The point-list loft

A NuoCAD-own command beside upstream's `solid.loft`: sections given as a plane and a closed list
of outline points each, or a single point as an apex at either end; a skin that is ruled or
smooth. The kernel draws a closed interpolated curve through each list and lofts through them,
which is what Studio's `src/cad/build/recipes.ts` does with replicad today. It names the faces
`start`, `end` and `skin`; finer names for a wing's skin are decided with K1.

## Steps

Each step lands with its tests and, where it adds or changes a command, a recorded session
(`tests/sessions/`). Sizes are relative agent effort. "Milestone" is the porting guide's roadmap
(§16): 1 is the sketcher, 2 solids, 3 parameters and the timeline, 4 files. K1 to K3 are units of
milestone 2 and P1 is milestone 3; decision 17 keeps them in that order.

| Step | What | Waits for | Size |
|---|---|---|---|
| **S1** | Spline curves in the sketcher: `sketch.spline.fit_point`, `sketch.spline.control_point`, in the model, the solver, the profile finder and the kernel's profile segments. **Done** 2026-11-18: the solver holds a spline's points, not a fit spline's curve (planegcs has no natural cubic) | nothing | M |
| **K1** | Loft: the kernel operation with a ruled or smooth skin and apex ends, upstream's `solid.loft`, and the point-list loft | milestone 1 | M |
| **K2** | `solid.mirror` | milestone 1 | S |
| **K3** | `solid.revolve`, `solid.combine` (join, cut, intersect), with roles for the edges a combine makes | milestone 1 | M |
| **E1** | Packaging: the three entries, real dependency declarations, a build that emits, a version, and a published built package (JavaScript, type declarations and the worker; the WASM files come from the peer packages) that an npm project installs without bun or TypeScript 7. **Done** 2026-11-22 (`docs/library.md`): the worker is a fourth entry, `nuocad/worker`; no version is tagged until the repository is public (owner, 2026-11-22); until then a host installs a tarball packed from a checkout | nothing | S |
| **E2** | The step registry (one registry with the agent plan's `CommandDef`), with an extension's reads and external commands beside its steps; `defineCommand` and the schema builder exported from `nuocad/sdk`; schema 2 (`requires`, `owner`, units, `release`); the loader's extension path; `batch`. **Partly done** 2026-11-23 (`docs/plans/2026-11-22-mcp-library.md`, "Built so far"): the registry with `registerExtension`, reads and external commands, `defineCommand` in `nuocad/sdk`, `owner` and units in the log, the loader accepting a registered extension's steps, `batch`. Open: `requires`, `release`, opening without the extension | E1 | M |
| **E3** | The builder contract, the builder worker, regeneration by difference, the lock, registration by an embedding app; an extension step as a `CommandDef` whose `build` is its builder, its reads run with the builders, and its change report listing which values changed. **Partly done** 2026-11-23: the builder contract, regeneration by difference, the lock on owned steps, registration in code, `changed.values`. Open: the builder worker (builders and reads run in the runtime's process) | E2 | M |
| **E4** | The wing: Studio's wing builder as a registered extension generating one half, its result checked against Studio's numeric references. Built in Studio's repository (its step W2); the mirrored half is a mirrored placement (A1) | E3, K1 | M |
| **E5** | The zip loader, the manifest, the two version rules, "without the extension" in the UI | E3 | M |
| **E6** | Signing and the install review | E5 | S |
| **E7** | The SDK's UI: generated dialogs and context-menu entries, widgets as data, canvases of the extension's own | E3 | L |
| **E8** | NuoCAD's viewport and tools as components a host places in its own shell (only if "whose app shell" is answered that way) | E7 | L |
| **E9** | Scripts: the script as a user extension inside the file, the type stripper, the editor | E5 | M |
| **M1** | Rename `BodyMesh` to `Tessellation`; `tessellate` takes a purpose. **Done** 2026-11-23: `tessellate(body, purpose, tolerance?)` with `display` and `print`; a print tessellation (`PrintTessellation`: positions, indices and face ranges only) is welded (`src/kernel/tessellation.ts`) and refused when it is not closed, is empty, or its weld gap passes the tolerance (a body far from the origin); `edgeDefects` is the closed-mesh rule M2's kind check can take | nothing | S |
| **M2** | `MeshBody` and `MeshSurface`: the stored form, the kind check, display, picking, measure for a `MeshBody`, the refusals | M1 | M |
| **M3** | Mesh import with unit, gap and the original kept; the dialog's preview | M2 | M |
| **M4** | Mesh export (`file.save_mesh`) from the print `Tessellation` | M1 | S |
| **V1** | Results and overlays: stored results with their input hash and the stale mark, the three overlay kinds drawn from data, the results list | M2, E3 | M |
| **A1** | Components and occurrences: the ledger's scope widened, entries scoped to a component, rigid placement and mirrored placement, the browser tree | K3 | L |
| **A2** | References across components, with their conflicts, and each occurrence's resolved transform in the log | A1 | M |
| **A3** | Linked designs with parameter values | A1, P1 | M |
| **P1** | `parameters.*`, `expr.evaluate` and the `ExpressionEvaluator` seam (milestone 3); expressions in extension values; replay with values from outside | milestone 2 | M |

S1, E1 and M1 wait for nothing and touch different files. E2 and E3 can be built before
solids exist, tested with an extension that generates a sketch and an extrude.

The MCP server a host builds from NuoCAD's is not a step of this plan: stage 4 (the MCP adapter)
of `docs/plans/2026-11-21-agent-interface.md` delivers `nuocad/mcp` and `nuocad/mcp/server`, the
host's options, the protocol messages that list and describe commands across processes, and the
handlers for external commands. E2 and E3 deliver what it serves of an extension: its reads and
external commands in the one registry, and the change report of its steps.

## What Studio waits for

Step ids on the right are those of `docs/studio-on-nuocad-plan.md` in `ungerik/WingwrightStudio`.

| Here | Studio's step |
|---|---|
| E1 | W1: Studio depends on NuoCAD and both run on one replicad |
| E3, K1 | W2: one half of the wing as an extension (this plan's E4) |
| K1, K3 | W3: bodies, revolved parts and control surfaces as extensions |
| A1, A2 | W4: the aircraft as an assembly, with mirrored placements |
| E2 | W5: the `.wingwright` file, examples and importers |
| E7, and E8 if chosen | W6: Studio's editors on the SDK's UI |
| E5, E6 | W7: the Wingwright extensions as signed zips |
| M2, M3, M4, milestone 4 (STEP) | W8: imported parts |
| P1, A3, K3 | W9: parts with parameters, the landing gear first |
| V1 | W10: analysis results as overlays |
| Agent-interface stage 4, E2, E3 | W11 (proposed 2026-11-22, pending in Studio's plan): Studio's MCP server, `wingwright-studio`, built with `createServer` in Electron's main process over the window's runtime, with NuoCAD's tools, the Wingwright reads and the AeroSandbox analysis as an external command |

## Done when

- A wing made in Studio's wing builder is one step in the log, opens in standalone NuoCAD without
  the extension as locked loft steps under a warning, and with the extension's zip
  installed as one editable wing step.
- Changing the wing's chord writes one unit, undoes as one, and a later step that refers to the
  wing's skin still resolves.
- A user confirms `release`, edits a generated loft by hand, and the extension, loaded again,
  leaves those steps alone.
- An STL file imported with a unit and a gap becomes a `MeshBody`, measures a volume and exports
  again; one with a hole becomes a `MeshSurface` and says where it is open.
- An aircraft is an assembly of components, each placed in its parent, and a part attached to a
  face of another component follows it. A reader without the kernel finds the attached part's new
  transform in the log.
- Twin fins placed off-centre and mirrored across the centre plane land on opposite sides at the
  same offset as a hand-placed pair.
- A script of a few lines makes a row of holes and is one step.
- An extension writes a pressure result over a wing. The file reopens in standalone NuoCAD without
  the extension and shows the overlay with its legend; changing the wing marks the result stale.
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
- **Result size.** A dense pressure field for each analysis case, kept for several cases, can
  outweigh the design by far. Results are assets that compress in the zip, and the results list
  lets a user delete them.

## Not in this plan

- **The extension store:** the same zip from a server, with accounts, upload and review.
- **Mesh editing UI** (decision 15) and tools that change a mesh's vertex count.
- **Joints, motion and an assembly solver** (`joint.*`, `assembly.constraint.*`).
- **`mesh.convert`,** a closed mesh rebuilt as a solid.
- **Finer face names for lofts,** beyond `start`, `end` and `skin`.
- **Animated overlays, slices and volumes** of results, beyond the three overlay kinds of V1.
- **Incremental replay** and the kernel supervisor, which are their own `TODOS.md` items and
  become more pressing here.
