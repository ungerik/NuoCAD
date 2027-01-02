# NuoCAD

NuoCAD is an AI-native, browser-first parametric CAD platform, runtime, and embeddable library.

Most text-to-CAD systems can emit syntactically valid geometry, yet none of them know engineering.
They do not know that a wing rib in a fabric-covered wood aircraft is a built-up truss with plywood
gussets, that the same rib in a riveted metal aircraft is a flanged sheet channel formed over a block,
or that a hot-wire-cut foam wing has no ribs at all and needs hard bulkheads instead. Geometry is
not the bottleneck; engineering judgment is.

NuoCAD is built around three pillars:

1. **A mechanical-engineering knowledge library** that lives in authored prose outside model weights
   — carrying construction selection criteria, negative knowledge ("do not build this part"),
   manufacturing trade-offs, and runnable examples with deterministic assertions.
2. **An append-only design log shared by humans and AI agents** — recording resolved operations and
   author intent, replaying deterministically without a model, and surfacing broken downstream
   references as explicit conflicts instead of guessing silently.
3. **A thin, embeddable CAD runtime and browser app** (`src/runtime`, `src/ui`, and the `nuocad`
   package) that exposes a single command registry to direct manipulation, extensions, and MCP agents
   alike, free for personal and internal use ([licence](#licence--attribution)).

## Core Design Principles

- **Knowledge lives in readable, verifiable prose, not weights.** Engineering judgment is
  opinionated, shop-specific, and supplier-dependent. Keeping it in authored units outside the model
  lets engineers inspect it, disagree with it, verify it against exact measurements, and fork it.
- **Direct manipulation and AI are two writers to one document.** Language has a precision ceiling
  for spatial intent: an agent can choose a construction family and derive a part's outer envelope,
  while a human places cutouts or tweaks geometry by hand. Every UI edit writes to the same
  append-only log as an agent call, and the human in the loop resolves ambiguity when a retroactive
  edit invalidates a downstream reference.
- **Deterministic replay and loud conflicts.** The document is an append-only log of resolved
  operations (`op`, `amend`, `retract`, `resolution`, `head`) — never prompts to re-infer. Every
  mutation carries `intent`, `expected_revision` (monotonic optimistic concurrency), and
  `operationId` (idempotency). Entity references address stable semantic roles
  `(stepId, index, role)`; an orphaned binding becomes a structured conflict carrying the original
  `intent` rather than silently snapping to a wrong edge.
- **One command registry, compact MCP surface.** Commands are defined once with typed, semantic
  schemas and reached by agents through a small set of generic MCP tools (`read`, `execute`,
  `batch`, `list_commands`, `describe_command`, `get_state`, `get_history`, `get_operation`,
  `amend`, `retract`, `resolve`, plus host-supplied `file` and `external` handlers, and `screenshot` and `view`
  for pictures, cameras, picks and the user's selection, `show_design` for a live 3D view in the chat; through `nuocad-bridge` or the desktop app also `user` for asking the user in the app and hearing what they did, `ui` for a
  person's clicks and keys in the open tab or window, and `pending`, `cancel` and `running` for long calls). Mutations
  return structured measurements, before/after geometry diffs (`changed`), and diagnostic `notices`
  (open ends, under-constrained sketches, distorted profiles, broken downstream steps) rather than a
  silent `ok`.
- **Exports are reads, and leave evidence.** An export (STL, 3MF, STEP, DXF, and for agents OBJ and GLB)
  is a read: it writes no log entry, it is refused while any step fails, conflicts or is skipped,
  it writes nothing while a requirement is not met until the caller repeats it with `proceed: true`
  (the app asks first), and NuoCAD's core returns the bytes for the app or host to save (`nuocad-mcp`'s `file` tool
  writes them to a `path`). In the app, **Export on save** in Design Properties writes STL, 3MF or STEP only
  beside a local `.nuocad` file. Grant access with File › Choose Folder for Export on Save….
  Each file saved adds a record to `evidence.jsonl` in the `.nuocad` container: the command and its parameters, the
  log revision the file came from, and the file's name, size and SHA-256 (with each member's hash for a zip).
  `bun scripts/project.ts evidence design.nuocad part.stl` names the revision a file was made from.
  A new export lands with its evidence record (`recordExport` in `src/ui/file.ts`,
  `src/project/evidence.ts`).
- **General-purpose core, open to domain specialization.** NuoCAD is general-purpose first. It
  ships both as a standalone browser CAD app and as a library (`nuocad`) that host applications can
  embed and extend with domain-specific commands (`defineCommand`, `registerExtension`). Aviation —
  with Wingwright Studio as the first embedding app and extension suite — is the exemplar
  customization and dogfood domain, not the scope of the core.
- **Browser-native stack.** TypeScript over NuoCAD's own kernel module, OpenCascade behind a Rust interface compiled to
  WebAssembly (`kernel/`), solidcraft's sketch solver compiled the same way, React, and Three.js. OpenCascade in the module
  is LGPL 2.1 and retains its own terms under both the BSL and commercial licences.
  See [Notices](#notices) for distribution instructions.

## Tracking SolidCraft's CAD Vocabulary

Rather than inventing an untested basic CAD surface from scratch, NuoCAD ports the command
vocabulary, behavioural semantics, oracle test cases, and UI ergonomics of
[SolidCraft](https://github.com/tangency-labs/solidcraft) (MIT OR Apache-2.0; its geometry kernel solidcore Apache-2.0) — **porting behaviour
and data, not Rust** — onto NuoCAD's TypeScript, OCCT, and append-only-log stack. The one exception is upstream's Rust
solver for sketches, which NuoCAD builds from upstream's source and runs as it is.
Upstream progress is tracked systematically against a commit-pinned ledger
([docs/solidcraft-port-ledger.md](docs/solidcraft-port-ledger.md)) with automated extraction, sync,
and documentation checks.

By design, NuoCAD builds **a trustworthy, human-usable CAD app first** (sketching → solids →
parametric editing and timeline → file I/O and views → real-part human testing) before layering
knowledge-driven AI workflows on top ([docs/solidcraft-porting-guide.md](docs/solidcraft-porting-guide.md)).

## Current Status

### Built today

- **Append-only document & `.nuocad` project container** (`src/log/`, `src/project/`,
  `src/ops/replay.ts`): log parsing/serialization, deterministic memoized replay, undo/redo via
  `head` entries, zip files or unpacked folders (`manifest.json`, `log.jsonl`, assets, session/voice-note
  sidecars, and export evidence records), step-by-step construction playback, and the design properties (project,
  part number, revision, author, organization, description, material, finish and license: `document.metadata*` and
  File › Design Properties…; recorded as log steps, and a 3MF export's Title, Designer, Description and LicenseTerms;
  a 3MF also carries the design's dates and each object's part number, a STEP export its part number, description and
  revision).
- **Components and bill of materials** (`src/ops/components.ts`, `src/ops/partprops.ts`, `src/ops/bom.ts`): a component
  tree (`component.*`, the browser's component tree), each component's part properties (part number, description,
  revision, material, finish, bill of materials type and quantity, free properties: `component.metadata*`, recorded as
  log steps), and `assembly.bom`, a parts list (flat, top level or all levels) as rows or CSV text, with each part's mass
  when asked for. Placements can carry their own bill-of-materials type (`occurrence.bom_type`), and agents can link
  another design file into a component with parameter values (`component.insert_design`), extract a component into a
  file of its own (`component.extract`), or package a design with everything it links into one file (`file.package`).
- **Materials and mass** (`src/ops/materials.ts`, `src/ops/materialCard.ts`). Use Physical Material (`material.assign`)
  to choose one of thirteen materials or create your own with a density, an optional colour and optional engineering
  data, or give one body the mass its data sheet says (`body.mass`). NuoCAD uses Default (1.29 g/cm³) for solids without a
  material and flags the estimate. Measure shows a
  body's mass (`inspect.measure`), Properties shows a component's mass (`component.properties`) and Center of Mass
  weighs the whole design or selected bodies (`inspect.center_of_mass`).
- **Parametric 2D sketcher** (`src/sketch/`, `src/ops/sketchops.ts`): solidcraft's Rust solver, with
  lines, circles, arcs, ellipses, fit and control-point splines, polygons, slots, rectangles,
  construction geometry, constraints, driving/driven dimensions, DOF and redundancy reporting,
  trim/break/extend/offset/fillet/chamfer/mirror/move/patterns, reference geometry (project,
  intersect, include 3D, break link, sketch on face), DXF export, and SVG and DXF import with a
  filter set for text, hatching, dimension clutter, colours and layers. 3D sketch curves
  ([docs/plans/2026-12-18-3d-sketches.md](docs/plans/2026-12-18-3d-sketches.md)): 3D points, lines, arcs and fit and
  control point splines off the sketch plane (`sketch.create3d`, `sketch.options` `sketch_3d`), and Move/Copy off the
  plane (`sketch.move` `spatial` and `z`, the 3D Manipulator in the Move/Copy dialog). For agents, dimensions can also
  carry tolerances, ISO fits and feature counts (`sketch.dimension_tolerance`), and sketches support curves from
  formulas over the design's parameters (`sketch.equation_curve`), conics, 2D and 3D blend curves, text (`sketch.text`),
  tangent circles, curved slots, edge-center rectangles, centerlines and infinite lines, spline editing, sketch copy/paste,
  groups, transforms, divided curves, linked-reference management, and 3D helices, intersection curves, surface projections
  and 3D constraints.
- **3D B-Rep kernel seam** (`src/kernel/`): OpenCascade in NuoCAD's own WebAssembly module (`kernel/`) with extrude (including
  an interactive canvas arrow manipulator, taper, Through All, Two Sides and To Object), booleans
  (`solid.combine` and the extrude's join, cut and intersect), body lists that follow a step (`target_features`,
  `tool_features`, `body_features`: every body a step makes, also after an edit adds one), basic solids in one step (`solid.box`, `solid.cylinder`,
  `solid.cone`, `solid.sphere`, `solid.torus`, `solid.wedge`, with their dialogs), fillet (a radius on edges, or a full round of an end), chamfer (equal, two distances, or a distance and an angle), shell (`solid.shell`: walls inward, outward or to both sides, with the picked faces open), split body (`solid.split_body`: by planes, a face, whole bodies or sketch curves, or trimmed to one piece), revolve and loft (`solid.revolve`, `solid.loft`),
  holes (`solid.hole`: simple,
  drilled, counterbore, countersink, ISO 273 clearance with screw-head recesses, tapped with a
  cosmetic or modelled thread, and sketch-point placement), thin supporting walls along sketch curves, filled out to the part (`solid.rib`; `solid.web` for a grid of them, as in a tray; each with its dialog), springs, worms and helical grooves (`solid.coil`, of a wire or a sketched shape), screw threads on
  shafts and in holes, cosmetic or modelled (`solid.thread`), emboss on flat faces and
  cylinder walls, NuoCAD's own `solid.engrave` (V, ball and flat tools along sketch curves), pipes and sweeps
  along planar and 3D sketch curves (`solid.pipe`, `solid.sweep`, a sweep also with a twist, with their Pipe and Sweep dialogs), moving, turning and
  copying whole bodies and mirroring them in a plane (`solid.move`, `solid.mirror`, with their Move/Copy and Mirror dialogs), rows, grids and rings of bodies,
  of features, or of a pocket, hole or boss by its picked faces
  (`solid.pattern.rectangular`, `solid.pattern.circular`, with their dialogs), and along a path (`solid.pattern.path`),
  changes to a finished body by its faces (`solid.offset_face`, `solid.transform_face`, `solid.replace_face`, `solid.split_face`,
  `face.delete`), `solid.vertex_chamfer`, `solid.convert_blend`, `solid.scale`, `solid.align`, `body.repair`, what a solid passes through as it moves (`solid.solid_sweep`), the
  cells that bodies close in (`solid.boundary_fill`) and a box round bodies (`solid.bounding_solid`), for agents, without dialogs yet,
  construction planes, axes and points made from faces, edges, corners, sketches and each other (`construct.plane.*`,
  `construct.axis.*`, `construct.point.*`, each with its dialog; `construct.plane`, `construct.axis` and `construct.point`
  find the way from what is picked), which follow what they are made from as the sketches on them do,
  semantic face/edge/corner role naming, exact measurements, display/print tessellation, mesh
  export (`file.save_mesh`: binary or ASCII STL or 3MF in the app, and for agents also OBJ and GLB, per-face ASCII STL
  solids, component grouping and print-bed placement; chord quality, output units, one file or one per body),
  STEP export (`file.export_step`: each body a named solid or surface model of one AP242 product, and a design with
  components as an assembly, a product per component and a placement per occurrence; on request with a stamp of the design it
  was made from, which `file.verify_export` checks), a flat face as a DXF drawing (`file.export_face_dxf`), and STEP import
  (`file.insert_step`: each solid of the file a body in a component of its own, which takes the file's part number,
  description and revision, an assembly as nested components with a part placed several times kept as one component,
  the file kept as a design asset, its faces and edges usable by later steps; imports may stay linked to their STEP
  files with `component.links`, `component.update_links`, `component.relink`, `component.break_link`, and File › Update
  Links…, matching parts, placements, bodies and faces by geometry when a file changes while keeping the design
  buildable from its saved copy when the file is gone), other designs as linked components, for agents
  (`component.insert_design` with values for the design's parameters, updated as linked STEP files are, `component.extract` of a
  component into a file of its own, `file.package` of a design with all it links), mesh bodies
  (`file.insert_mesh`: STL, OBJ, PLY, 3MF and glTF meshes as mesh bodies, the file kept as a design asset; Blender
  files, glTF in several files or compressed and zipped models converted as they are inserted; a glTF's and a Blender
  file's materials and images shown on the bodies;
  `mesh.convert` rebuilds a closed one as a solid of flat faces; STEP files carry them as AP242 tessellated geometry
  both ways; `file.stl_to_step` converts an STL file).
- **Parameters and expressions** (`src/ops/expr.ts`, `src/ops/parameters.ts`, `src/ops/exprFields.ts`; step P1 of
  [docs/plans/2026-11-18-extensions-mesh-assemblies.md](docs/plans/2026-11-18-extensions-mesh-assemblies.md)): the
  design's user and text parameters (`parameters.*` and `expr.evaluate`: add, change, rename, delete, groups,
  favourites, import and export as text), each change a log step that replay applies before any other step, so a
  change re-evaluates every step that reads it; expressions with units and functions, or a definition such as
  `w = 80`, in the extrude's, fillet's, chamfer's, shell's, hole's, coil's, rib's, web's, thread's, basic solid's, move's, solid pattern's, thicken's, construction
  plane's and point's and sketch dimension's values, in extension steps and in the registry's reads; a rename that rewrites every value reading the name; and the Parameters window (SOLID › CONFIGURE ›
  Change Parameters, File › Change Parameters…). `inspect.parameter_variants` tries named sets of
  values in a copy of the design and says what volume and how many bodies each gives and what breaks;
  `inspect.parameter_sweep` says at which values of one parameter something breaks.
- **Surface bodies and surface tools** (`src/ops/surfacetools.ts`, `src/ops/surfaceshape.ts`, `kernel/geom/src/fair.rs`,
  [docs/plans/2026-12-07-surfaces.md](docs/plans/2026-12-07-surfaces.md)): zero-thickness surface bodies
  (`surface.extrude`, `surface.revolve`, `surface.sweep`, `surface.loft`) and `surface.thicken`, which makes a solid of
  one; the tools for open shells, an imported STEP shell included (stitch into a solid, unstitch, reverse normal,
  offset, patch, trim, untrim, extend); ruled, blend and boundary surfaces, surface fillet and chamfer; and fair and
  match.
- **Components and placements** (`src/ops/components.ts`, `src/ops/occurrences.ts`, `src/ops/joints/`,
  [docs/plans/2026-11-18-extensions-mesh-assemblies.md](docs/plans/2026-11-18-extensions-mesh-assemblies.md),
  [docs/plans/2027-01-01-agent-command-interfaces.md](docs/plans/2027-01-01-agent-command-interfaces.md)): the
  component tree with an active component; a component placed once or several times (`occurrence.copy`, `.move`,
  `.ground`, `.reparent`), set onto another part by their faces, edges or corners (`occurrence.align`, for agents), Paste New, and Mirror as the same part or the opposite hand; every placement drawn, measured,
  checked for clearance and exported where it stands; the browser's Placements and a Move dialog; joints between placed parts (`joint.create`, `.rigid_group`, `.delete`,
  `.list`, `.solve`, `occurrence.drag`, `component.unlock`) with a dialog, symbols in the view and parts pulled within
  their joints, and named positions of an assembly (`component.capture_position`, `.apply_position`, `.positions`). For
  agents: saved views and a design's front frame (`view.save`, `.list`, `.delete`, `.frame`, `.normal_to`),
  editing a linked part in place, pasting from another design and finding where a part is used
  (`component.edit_in_place`, `component.paste_from_design`, `inspect.where_used`), and trying any change on a
  copy before landing it (`edit.try`).
- **Appearances** (`src/ops/appearance.ts`, `appearance.*`, "Appearances" in
  [docs/plans/2026-11-18-extensions-mesh-assemblies.md](docs/plans/2026-11-18-extensions-mesh-assemblies.md)): plain
  looks (a colour and an opacity: one of upstream's twenty library looks, or a custom colour) on bodies, faces and
  components, recorded as log steps without a timeline row; the Appearance dialog (SOLID › MODIFY › Appearance, A);
  see-through faces in the viewport and in agent pictures; and the looks written into 3MF and STEP exports and read
  back from STEP files.
- **Clearance, interference and requirements** (`src/ops/clearance.ts`, `src/ops/requirements.ts`,
  [docs/plans/2026-12-16-clearance-requirements.md](docs/plans/2026-12-16-clearance-requirements.md)):
  `inspect.clearance`, `inspect.interference` and NuoCAD's directional `inspect.gap`, measured on the exact faces;
  `inspect.distance_to_body`, how far points lie from a solid's skin, negative inside it;
  `inspect.compare`, where and by how much two bodies differ (SOLID › INSPECT › Compare Bodies);
  `inspect.compare_designs`, which bodies and steps differ between two design files or two states of one design
  (SOLID › INSPECT › Compare Designs);
  upstream's intended contacts; requirements in the log (`requirement.clearance`, `requirement.no_overlap`,
  `requirement.rationale`) checked again on every replay, never loosened without a reason; and the Interference dialog
  (SOLID › INSPECT) with Make requirement, beside a Requirements folder in the browser.
- **[Section Analysis](docs/plans/2026-12-27-section-view.md)** (INSPECT › Section Analysis) cuts the view open
  with up to six planes or a slice. The bodies stay whole. Save sections by name and show them again from the
  browser's Analysis folder. While editing a sketch, turn on Slice to see inside at its plane.
  Agents can make the same cuts with `inspect.section` and measure them with `inspect.section.measure`.
- **Canvases and plan scans** (`src/ops/canvas*.ts`, `src/image/`, `src/compute/`, `src/bridge/`,
  [docs/compute-bridge.md](docs/compute-bridge.md)): reference images on a plane or a body's face
  (decals), calibrated, straightened and framed by a sketch; tracing an image into a sketch
  (`canvas.to_sketch`); and Vectorize, which draws a canvas as SVG with the Unlimited-SVG model
  through a Hugging Face endpoint, a Hugging Face Space or the local `nuocad-bridge`.
- **Browser CAD app** (`src/ui/`): React + Three.js viewport, an interface on Tailwind CSS v4 and Base UI, built-in
  light and dark themes and imported T3 Code or VS Code colour themes (Preferences › Appearance;
  [docs/themes.md](docs/themes.md)), live previews, [selection tools](docs/plans/2026-12-27-selection-tools.md)
  (box, lasso, Select Other, filters and rules), feature timeline, browser tree, preferences, command search and
  construction replay bar.
- **[Saving and opening designs](docs/plans/2026-12-21-file-storage.md)**. Use File › Save As… (Ctrl+Shift+S)
  to choose a destination and frame the preview. File › Open… (Ctrl+O) offers the same places. Save (Ctrl+S)
  returns to the last one and asks where to save a new design. After a crash or a closed tab, NuoCAD offers the changes
  you had not saved.
  - **Browser Workspace** keeps designs in this browser by default. For a portable copy choose Local ZIP
    (`.nuocad`). Local Folder needs a Chromium-based browser or the desktop app. A folder lets Git compare
    individual files. To commit locally, use Git yourself or the [library](docs/library.md).
  - **GitHub** saves a folder or zip at the repository root or in a subfolder. Open accepts a public
    `owner/repo`. For a private repository use a personal access token or sign in from the desktop app.
  - **Dropbox, Google Drive, OneDrive and S3** store a `.nuocad` file. Sign in with the service or enter
    credentials. For S3, check the [bucket settings](docs/deploy.md#s3-bucket-settings).
- **[solidcraft designs](docs/plans/2026-12-28-solidcraft-files.md)** (`.sc`, `.solidcraft`) open with File › Open…
  as editable NuoCAD designs: sketches, constraints, parameters, features, components, looks, materials and canvases
  become steps. A window lists what NuoCAD could not take over and what came out different.
- **[Design links](docs/design-links.md)** open a design in the browser or desktop app. Share an editable copy,
  show the finished part or play its construction. Try [the ribs demo](https://nuocad.com/#demo=ribs).
- **Embeddable library, extensions & MCP server** (`src/lib/`, `src/mcp/`, `src/runtime/`,
  [docs/library.md](docs/library.md)): headless runtime (`nuocad`), Web Worker host with
  multi-client `MessagePort` push so an agent and the live viewport share one design
  (`nuocad/worker`), extension SDK (`nuocad/sdk`), mountable UI (`nuocad/ui`),
  read-only React viewer (`nuocad/viewer`), framework-agnostic
  MCP tools/resources (`nuocad/mcp`), Node MCP server over stdio or Streamable HTTP
  (`nuocad/mcp/server`), and the `nuocad-mcp` CLI.
- **Agent views** (`src/mcp/view.ts`, `src/ui/agent/`, `src/view/`, `src/bridge/`,
  [docs/plans/2026-12-18-agent-views.md](docs/plans/2026-12-18-agent-views.md)): a local agent (Claude Code, Codex)
  works in the open tab through `nuocad-bridge` (Preferences › Compute & MCP › MCP & Agent access), or in the desktop app's window
  with no bridge (its own listener, the same Agent access), and before a tab links on a
  design of the bridge's own. With `screenshot` and `view` it can take labelled pictures from its own camera, hide or
  fade bodies in one picture, pick and highlight geometry, and set the user's selection by item or rule (`select.*`).
  The `section` parameter of `screenshot` cuts just that picture or shows the model whole.
  `show_design` puts a live 3D view of the design in the chat of a client that shows MCP Apps, which
  follows every change, shows the agent's highlights and tells the agent what the user clicks; `user` (`src/mcp/user.ts`)
  opens a card in the app asking the user to pick geometry or adjust a value and reports what the user selected, changed
  or opened, and `nuocad-mcp` in auto mode exposes the same feed through the MCP Events extension (`src/mcp/events.ts`);
  `sketch.picture` draws one sketch plane at a known scale and `inspect.compare_picture` scores the
  model's outline against a reference picture; `nuocad-mcp` draws the same pictures in software without a browser, and started with no design
  file works in the tab linked to the bridge, or on a design of its own that moves into a tab linking later while it
  changed nothing; the bridge's MCP debug window
  shows every call, reply and picture and exports a session as a calls file for `tests/sessions/`.
- **Desktop app** (`src/electron/`,
  [docs/plans/2026-12-20-electron-edition.md](docs/plans/2026-12-20-electron-edition.md)): the browser app in an
  Electron window for macOS, Windows and Linux, built for each version's GitHub release and updated from there; compute
  jobs and the HF token stay in the app's main process (This computer runs nuocad-bridge's configured programs without
  the bridge), and local agents reach the window without `nuocad-bridge`
  ([docs/compute-bridge.md](docs/compute-bridge.md), "Electron"). Desktop docs:
  [tutorial](docs/desktop/tutorial.md), [how-to guides](docs/desktop/howto.md),
  [reference](docs/desktop/reference.md), and [architecture & security explanation](docs/desktop/explanation.md).
- **Plugin for Claude Code, Codex and Antigravity** ([plugins/nuocad/](plugins/nuocad/README.md),
  [docs/plans/2026-12-20-agent-plugin.md](docs/plans/2026-12-20-agent-plugin.md)): `nuocad-mcp` as the plugin's
  server, and two skills (`design-part`, `verify-design`) whose worked examples run in the tests.
- **Verification corpus** (`tests/`, [tests/sessions/README.md](tests/sessions/README.md)): SolidCraft
  oracle cases, hostile-parameter and schema tests, kernel/solver/runtime/UI suites, recorded
  `.nuocad` sessions checked against golden files on every run, and thirty-seven parts of the public BenchCAD dataset, built and
  edited with NuoCAD's commands and compared with its STEP files
  ([tests/fixtures/benchcad/README.md](tests/fixtures/benchcad/README.md); twenty-six run every time, the others
  with `scripts/test.sh --bench`).

### Planned / in progress

Every plan is listed in [docs/plans/README.md](docs/plans/README.md).

- **Broader 3D solid modelling**: a dialog for patterns along a path (`solid.pattern.path` is built for agents). Of the surface commands,
  `surface.morph`, `surface.offset_curve` and `surface.midsurface` are not ported yet, with the reasons in
  [docs/plans/2026-12-07-surfaces.md](docs/plans/2026-12-07-surfaces.md). `surface.edit_face`, `surface.from_net`,
  `surface.inset` and `surface.rebuild` are not ported yet either and are listed in [TODOS.md](TODOS.md).
- **Assemblies, part libraries & mesh primitives**: part libraries, and
  `MeshBody`/`MeshSurface` primitives alongside full
  extension packaging ([docs/plans/2026-11-18-extensions-mesh-assemblies.md](docs/plans/2026-11-18-extensions-mesh-assemblies.md)).
- **UI shell redesign & unified command registry**: ribbon/card shell alignment
  ([docs/plans/2026-12-07-shell-redesign.md](docs/plans/2026-12-07-shell-redesign.md)) and migrating
  all mutating commands into `src/ops/commands/` with postconditions and richer agent inspection
  ([docs/plans/2026-11-21-agent-interface.md](docs/plans/2026-11-21-agent-interface.md)).
- **Feature demos**: fifty-six scripted demos that together show the construction commands (still without a demo:
  `appearance.paste`; `DEMO_UNCOVERED` in `tests/sessions.test.ts`), watched in the app and then
  taken over as an editable design, each also a regression test that replays it fast and compares a picture of the
  finished part ("Feature demos" in
  [docs/plans/2026-11-18-construction-replay.md](docs/plans/2026-11-18-construction-replay.md)). They play from
  Help › Demos…; Stop halts one, to resume it or to continue from that step as your own design. File › Open Demo
  Design… opens a demo's finished design at once, without playing it.
- **Mechanical-engineering knowledge library**: authoring the first reference unit
  (`parts/aircraft/rib.solid-sheet.md`) and runtime verification workflow once the core CAD
  milestones are ready ([docs/design.md](docs/design.md)).

## Quick Start

```sh
bun install --frozen-lockfile   # pinned dependencies (tsc, ajv, tsx, vite, React, three, fflate, MCP SDK)
scripts/kernel/sketch-file.sh   # get the sketch solver's WebAssembly file; builds it with cargo where no release has it
scripts/kernel/fetch.sh         # get the kernel module (OpenCascade); where these sources have no release: scripts/kernel/dev.sh release (Docker)
bun run dev                     # launch the browser CAD app at http://localhost:5173
bun run build:lib               # build the embeddable `nuocad` package and the `nuocad-mcp` and `nuocad-bridge` CLIs into dist/lib and dist/types
bun run electron                # build and open the desktop app (Electron); electron:dev opens it on the dev server
bun run package:desktop         # package the desktop app for this system into dist/desktop (--mac, --win, --linux, --dir, --release)
scripts/macos-local-signing.sh  # once per Mac: an identity local macOS builds are signed with, so the keychain asks once
bun run check                   # type-check src/, spec/, tests/, and scripts/
bun run test                    # run vitest (oracle cases, sketch/kernel/solver/runtime/UI tests, recorded sessions)
scripts/test.sh                 # run all checks: tsc, vitest, app build, doc checks, and negative fixtures (no cargo, no network)
scripts/test.sh --affected      # run only the vitest files a change can affect while working (does not replace scripts/test.sh)
scripts/test.sh --kernel        # optional: check the kernel module (kernel/, Docker) and the sketch solver from its Rust sources (cargo)
```

For embedding `nuocad` in a host app, registering extensions, or connecting an AI client over MCP
(e.g. `npx nuocad-mcp design.nuocad`), see [docs/library.md](docs/library.md). For running, packaging, signing, and
connecting agents to the Electron desktop app, see the [desktop tutorial](docs/desktop/tutorial.md),
[how-to guides](docs/desktop/howto.md), [reference](docs/desktop/reference.md), and
[architecture explanation](docs/desktop/explanation.md).

To give a coding agent NuoCAD as a plugin, add this repository as a marketplace: in Claude Code
`claude plugin marketplace add ungerik/NuoCAD` and then `claude plugin install nuocad@nuocad`, in Codex
`codex plugin marketplace add ungerik/NuoCAD` and then `codex plugin add nuocad@nuocad`. The plugin runs the release its
lockfile pins (`v0.12.0`); to run a checkout instead, see [plugins/nuocad/README.md](plugins/nuocad/README.md).

### Tool Versions

Supported tool versions: `bash` ≥ 3.2 (macOS's default works; no `mapfile`, no associative arrays),
`git` ≥ 2.40, `jq` ≥ 1.7, `bun` ≥ 1.3, `python3` ≥ 3.11 (for doc checks and `scripts/lib/*.py`), `node` ≥ 22 (the
plugin's listing suite, which `bun run test` runs, and `scripts/test.sh --affected`).
`cargo` and `rustup` are needed by `scripts/solidcraft-extract.sh` and `scripts/solidcraft-sync.sh`'s
upstream build, which read the pinned revision's `rust-version` and report the `rustup` command to
run when yours is older, and by `scripts/solidcraft-capture.py build` (upstream's desktop app, for reference
screenshots and, with `ffmpeg`, crops and clips). The app and the tests need two built files, once for each change of their
sources: the kernel module and the sketch solver. `scripts/kernel/fetch.sh` downloads the kernel module from this
repository's releases; where there is none for the checkout's sources, `scripts/kernel/dev.sh release` builds it in Docker,
which takes about half an hour the first time. `scripts/kernel/sketch-file.sh` downloads the solver's built file from this repository's releases, or, where there is
none for the checkout's sources, builds it: that takes `cargo` with `rustup`, about 200 MB of solidcraft's source and 1 to
2 minutes. The optional `scripts/test.sh --kernel` builds it too, and needs Docker for the lane of the kernel module in
`kernel/`, whose Rust and Emscripten run inside the container. `uv` is needed only by `scripts/benchcad-lift.py`, which adds
BenchCAD test cases.
TypeScript 7.1.2 comes from `bun.lock`.
Chrome or Chromium is optional: `tests/browser-parity.test.ts`, `tests/browser-input.test.ts` and
`tests/browser-start.test.ts` run the app in a headless one, `tests/browser-live-view.test.ts` runs the live 3D view's
page in one, and all four are skipped without it (`NUOCAD_CHROME` names one the tests do not find on their own).

## Documentation & Repository Map

| Path | What it covers |
|---|---|
| [docs/design.md](docs/design.md) | Product vision, premises, ten-facet engineering model, and append-only document specification |
| [docs/design-links.md](docs/design-links.md) | Sharing a design, linking to a demo, playback and presentation options, and hosting a design file |
| [docs/rust-kernel-research.md](docs/rust-kernel-research.md) | Findings on a Rust kernel for NuoCAD: porting OpenCascade or wrapping it, gaps in the kernel, crashes, solidcore and other Rust kernels, OpenCascade as a project, the sketch solver PlaneGCS (NuoCAD's until 2026-12-28) and upstream's Rust solver, the LGPL, the toolchain |
| [docs/kernel-gate-km0.md](docs/kernel-gate-km0.md) | Gate KM0 (the kernel gate) report: a slice of NuoCAD's own OpenCascade module in `kernel/` built and measured against the adapter it has replaced since |
| [docs/kernel-overview.md](docs/kernel-overview.md) | Two pictures: which kernels and which solver NuoCAD computes with and how they are layered, and what their API looks like |
| [docs/kernel-api.md](docs/kernel-api.md) | The API of that module: requests, bodies, failures, what JSON cannot carry, and how a module is named, fetched and published |
| [docs/kernel-km2-rounds.md](docs/kernel-km2-rounds.md) | Step KM2 (rounds and walls) report: fillet, full round, chamfer, shell, draft, offset of faces and thicken in the kernel module, compared with replicad's adapter |
| [docs/kernel-km2-solids.md](docs/kernel-km2-solids.md) | Step KM2's (moving the operations) first family, solids and reads, moved into the module: what was compared, differences, projected size and the build for tests |
| [docs/kernel-km2-sweeps.md](docs/kernel-km2-sweeps.md) | The sweeps of step KM2 (moving the operations) moved into the module: sweeps, coils, revolves, lofts and wraps, differences and the owner's two decisions (2026-12-29) |
| [docs/kernel-km2-exchange-sections.md](docs/kernel-km2-exchange-sections.md) | Two more families of step KM2 (moving the operations): STEP files with solids from meshes, and sections with outlines; what was compared, what differs and why |
| [docs/kernel-km2-surfaces.md](docs/kernel-km2-surfaces.md) | The surfaces of step KM2 (moving the operations): the 21 operations that make, cut, join and reshape surface bodies in the kernel module, compared with replicad's adapter |
| [docs/kernel-km3-switch.md](docs/kernel-km3-switch.md) | Step KM3 (the switch) report: the app, the tests and the package on NuoCAD's own kernel module; what was compared, speed, download size and memory beside the old kernel, how bodies are freed |
| [kernel/README.md](kernel/README.md) | Layout, build commands, checked builds, solver patches and licence notes of NuoCAD's own kernel in Rust (`kernel/`): the sketch solver and the OpenCascade module, both of which the app runs |
| [docs/kernel-gate-ks0.md](docs/kernel-gate-ks0.md) | How solidcraft's Rust sketch solver compared with PlaneGCS on NuoCAD's tests and recordings before it replaced it, which designs moved and what was decided |
| [docs/desktop/tutorial.md](docs/desktop/tutorial.md) | Desktop app (Electron): getting started tutorial; beside [how-to guides](docs/desktop/howto.md), [reference](docs/desktop/reference.md), and [architecture & security explanation](docs/desktop/explanation.md) |
| [docs/library.md](docs/library.md) | Installing and embedding `nuocad`, Web Worker sharing, extensions, and `nuocad-mcp` |
| [docs/release.md](docs/release.md) | The version: the `VERSION` file, where it shows, how each merged pull request gets one and is released |
| [docs/deploy.md](docs/deploy.md) | The release to nuocad.com: what CI builds and uploads, the secrets and variable, the source archives' GitHub release and the written offer of source (the desktop app's `licences.txt` links them too), the legal pages, the unported placeholders (shown in `bun run dev`, compiled out of production builds) and the visitor wording, rollback |
| [plugins/nuocad/README.md](plugins/nuocad/README.md) | NuoCAD as a plugin for Claude Code, Codex and Antigravity: install, the launcher, what it fetches, where files go |
| [listings/README.md](listings/README.md) | The plugin's listings in plugin directories: what is prepared, what is left for the owner (none submitted) |
| [docs/cad-api.md](docs/cad-api.md) | Command catalogue, `Meta` contract, error taxonomy, semantic entity roles, and MCP mapping |
| [docs/compute-bridge.md](docs/compute-bridge.md) | Compute providers for Vectorize (Hugging Face Endpoint and Space) and the local `nuocad-bridge`: security model, API, the MCP relay into the open tab and the MCP debug window, config, a local vLLM, subprocess adapters, and the desktop app's compute, token and agent listener ("Electron") |
| [docs/themes.md](docs/themes.md) | Themes: picking and importing them (T3 Code and VS Code files), the theme file format and its `cad` section, the theme preferences, and themes in an embedding app |
| [docs/mcp-tutorial.md](docs/mcp-tutorial.md) | Step-by-step tutorial for connecting Claude Code, Codex, Antigravity or any MCP client to NuoCAD (Web and Electron editions; compiled into Help › MCP Tutorial) |
| [docs/solidcraft-porting-guide.md](docs/solidcraft-porting-guide.md) | First-ten-minutes orientation (§0), scope rules, invariants, tracking runbooks, and roadmap (§16) |
| [docs/solidcraft-port-ledger.md](docs/solidcraft-port-ledger.md) | Current upstream pin and status of every tracked port unit |
| [tests/sessions/README.md](tests/sessions/README.md) | How recorded `.nuocad` sessions and golden-file regression tests work |
| [demos/README.md](demos/README.md) | The feature demos in Help › Demos…: how to script and record one, and what each demo shows |
| [docs/plans/README.md](docs/plans/README.md) | Every plan, what it covers and its status |
| [CHANGELOG.md](CHANGELOG.md) | Chronological log of port iterations (with upstream commits) and NuoCAD features |
| [TODOS.md](TODOS.md) | Active backlog, parallel workstreams, and deferred items |
| [CONTRIBUTING.md](CONTRIBUTING.md) | How to contribute, and why every contributor agrees to the [CLA](CLA.md) once |

Top-level layout: `src/` (`kernel`, `sketch`, `mesh`, `formats`, `extensions`, `solidcraftImport`, `log`, `ops`, `project`,
`storage`, `runtime`, `mcp`, `lib`, `ui`, `electron`, `image`, `compute`, `bridge`, `view` (cameras, labels, picks and
the software renderer for agent pictures), and the shared helpers in `geom` and `util`), `spec/` (CAD API types,
generated catalogue, examples),
`scripts/` (port extraction/sync, reference captures of upstream's app, generators, test and packaging checks),
`tests/` (unit, oracle, UI, and recorded sessions), `demos/` (the feature demos the app bundles), `plugins/` (the agent
plugin), `listings/` (its prepared directory listings), `kernel/` (NuoCAD's own kernel in Rust: its OpenCascade module
and the API for sketches with solidcraft's sketch solver behind it), `site/` (nuocad.com's legal pages), `licenses/` (the LGPL and Apache licence
texts and the source pin), and `parts/`
(home of upcoming engineering knowledge units).

## Licence & Attribution

NuoCAD is licensed under the [Business Source License 1.1](LICENSE) (SPDX: `BUSL-1.1`). Individuals and
companies of any size can use it for personal and internal purposes for free (including internal tools, evaluation, testing and
development). Any product, software, hardware or service made available to third parties outside your
organization — free or paid — requires a commercial licence.

### Can I use NuoCAD for free?

| What you do | Free? |
|---|---|
| Use the app at work to design parts, including parts your company sells | Yes |
| Install it for your team or your whole company, on your machines or your own servers | Yes |
| Modify it, extend it with your own commands, and use that version internally | Yes |
| Connect your own AI agents to it through MCP for internal work | Yes |
| Evaluate, test, develop against it, or share a fork with the BSL attached | Yes |
| Use it for personal projects, or for internal teaching and research | Yes |
| Use it at a consultancy to deliver designs to your clients | Yes |
| Offer it to third parties as a hosted service, SaaS feature or web configurator (free or paid) | No: needs a commercial licence |
| Build it into software, a product or a companion app distributed to third parties (free or paid) | No: needs a commercial licence |
| Run it as a feature of software or hardware on a customer's or user's device (free or paid) | No: needs a commercial licence |

The [Additional Use Grant](LICENSE) covers production use for personal and internal purposes only.
You can redistribute copies under the BSL, including modified copies, with the licence conspicuously
displayed, and make non-production use (evaluation, testing and development). Redistribution alone does
not give recipients permission to run NuoCAD as part of an external offering. If you offer such a
product or service — whether free of charge or for payment — arrange a commercial licence before
deployment.

Each version becomes available under the Apache License 2.0 four years after its first public
distribution under the BSL.

The geometry kernel is licensed apart, so that other projects can use it: `kernel/`, `src/kernel/client/` and
`src/kernel/generated/` are under the MIT licence or the Apache License 2.0 at your choice (SPDX: `MIT OR Apache-2.0`),
its crate `kernel/geom-solidcore` under the Apache License 2.0 alone ([kernel/README.md](kernel/README.md)).

### Commercial licence

Commercial licences are quoted per product. Write to [erik@erikunger.com](mailto:erik@erikunger.com)
or visit [unger.software](https://unger.software/) with what the product does and how it uses NuoCAD.

Contributions are welcome under the [Contributor License Agreement](CLA.md), which lets the commercial
licence cover contributed code too ([CONTRIBUTING.md](CONTRIBUTING.md) explains it).

### Notices

For browser distribution, run `bun run build:distribution` (requires network access) and publish
the entire `dist/app` directory, including `licences.txt` and `sources/`. The offline `bun run build`
is for local testing and omits the source archives. nuocad.com itself offers them in two GitHub
releases that its `licences.txt` links — `lgpl-sources-<hash>` (OCCT as its authors publish it,
pinned in `licenses/sources.txt`) and `kernel-<name>` (NuoCAD's kernel
module and the source archive that builds it, OCCT included) — together with a written offer of the same source, valid for at
least three years ([docs/deploy.md](docs/deploy.md)). The desktop app, whose downloads sit on the
same repository's releases, links the same two releases; its `licences.txt` adds Electron's licence
and a written offer of the source of Electron's own LGPL libraries. A host that ships the `nuocad`
package's kernel module must provide its notices (`dist/lib/nuocad-kernel.LICENCES.txt`) and its
source (and `dist/lib/sketch-solver.LICENCES.txt` for the sketch solver).

- Upstream and third-party notices: [NOTICE](NOTICE)
- Files adapted from SolidCraft, T3 Code and other upstream sources: [ATTRIBUTION.md](ATTRIBUTION.md)
