# TODOS

Deferred items with context. Format per gstack `review/TODOS-format.md`.

## DONE (moved into the plan) — Pilot-port one vertical slice under the porting guide

- **What:** `sketch.create` → `sketch.rectangle.two_point` → `sketch.finish` → `solid.extrude` → `solid.fillet` → `inspect.measure` over three oracle recipes, now step 3a of `docs/plans/2026-10-18-solidcraft-port-plan.md`.
- **Context:** Deferred by the 2026-10-18 CEO review; the owner accepted both voices' challenge at the 2026-10-19 gate (uc1b), so the pilot blocks the full contract instead of following it.

## P1 — The desktop edition on Electron (the plan)

- **What:** `docs/plans/2026-12-20-electron-edition.md`. EL1 (the window: `src/electron/`, `app://nuocad/`, the
  guards, `--smoke`), EL2 (title, closing with unsaved changes, the download link) and EL3 (compute and the HF
  token in the main process, This computer running bridge.json's programs) and EL4 (`bun run package:desktop`, the
  release workflow's desktop jobs and draft-then-publish, `.nuocad` files opening the app, the desktop's notices with
  the written offer for Electron's LGPL libraries, nuocad.com's legal links) and EL5 (electron-updater: checks at the
  start and daily, installs on quit or by Help › Restart to Update; Preferences › General turns the checks off; the
  policy's paragraph on them) and EL6 (the agent link, agent views V6: the bridge's relay in the main process,
  `src/electron/agentServer.ts`, its window linked over IPC, `src/ui/agent/windowLink.ts`; the bridge's credential and
  port file; Preferences' port, Use Port N and Copy Setup Commands) built 2026-12-20. Not offered to agents: Check for
  Updates and the update setting are the installed app's, Quit (NuoCAD › Quit NuoCAD, 2026-12-26) ends the app and the
  agent's own link with it, and preferences (Agent access and its port among them) have
  no MCP tool in either edition. Left for the first release: the owner's Apple secrets (`MAC_CSC_LINK`,
  `MAC_CSC_KEY_PASSWORD`, `APPLE_API_KEY_P8`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`) for a signed, notarized macOS
  build; the owner's legal sign-off on the privacy policy's desktop section (its wording was checked against the app
  on 2026-12-21: agent access without nuocad-bridge, the files it keeps, no install id sent). Left, not blocking: the MCP debug page says "bridge" and
  "tab" where the desktop serves it (`src/bridge/debugPage.ts`). Found by the ship review (2026-12-21), not fixed yet:
  a `.nuocad` file near `MAX_OPEN_BYTES` (512 MiB, `src/electron/api.ts`) goes to the window as one IPC message; on
  macOS 520 MiB arrived whole through a sandboxed preload (Electron 45.8.2, the final review's red team), Windows and
  Linux are untested, so check them before lowering the cap or streaming the file; the port file names only one listener, so with the bridge and the desktop both running the
  CLI's `nuocad-mcp` reaches whichever wrote it last, and after the desktop's listener stops, a bridge running beside
  it is found again only once it writes the file anew (restart it, or pass `nuocad-mcp` its port). The desktop does
  not write the bridge's port back: whatever answers that port could only prove it is the bridge by being sent the
  credential (a challenge the bridge answers without it would allow that). Tests not written yet: the redaction of the
  credential in Copy Setup Commands (`setupText` in `src/electron/main.ts`) and the update mode chosen per platform
  in `scripts/electron-package.ts`. Found by the final review (2026-12-21), left for later:
  - On Linux the AppImage often runs without Chromium's sandbox: electron-builder writes `--no-sandbox` into its
    desktop entry (`toolsets.appimage` unset), and its start script adds it where unprivileged user namespaces are
    refused (Ubuntu 24.04). Fix by building with a newer AppImage toolset, or ship a .deb or Flatpak beside it; the
    plan's EL1 says so.
  - electron-updater's AppImage install (`AppImageUpdater.doInstall`) deletes the old AppImage before it moves the
    new one in, so a failed move leaves no app. Upstream's; report it, or install by our own copy-then-rename.
  - On Windows a stop (cancel, quit) misses programs left running after the adapter's launcher exited: `taskkill /T`
    needs the root alive. A Job Object per job would end them all (`src/bridge/adapters.ts`, the bridge too).
  - A late installer error on Windows (an `error` event after `quitAndInstall` returned) quits the app anyway, as
    electron-updater scheduled the quit: the error box shows, the window it reopens closes with the quit.
  - The agent call log (`Tap`, `src/bridge/tap.ts`) keeps up to 500 calls with whole text results, as nuocad-bridge
    does: large exports can hold much memory. Cap the bytes kept as the pictures already are.
  - Test Connection for This computer shows each adapter's whole command line (`health()` in
    `src/bridge/adapters.ts`, as the bridge's /v1/health does): a credential passed as an argument would show.
  - No CI job starts the real app: the desktop workflow packages and publishes without a `--smoke` run. Add
    `node node_modules/electron/install.js` and the smoke tests (`xvfb-run` on Linux) to the desktop job.
  - A macOS build signed ad hoc (every build until the Apple secrets are in) has a new signature each time, so where
    an HF token is kept the keychain asks for its password again after every update (or local build) before the app
    reads its "NuoCAD Safe Storage" key; a start with no token kept never asks (the keychain is touched only to read
    or keep one). A Developer ID keeps one identity, so one "Always Allow" lasts; for local builds, signing with a
    self-signed code-signing certificate does the same: `scripts/macos-local-signing.sh` makes one, which
    `bun run package:desktop --mac` then signs with (2026-12-21).
- **Why:** design.md's ELECTRON-MCP and Distribution Plan: an app that installs, runs heavy work locally and lets a
  local agent in without `nuocad-bridge`.
- **Context:** The owner decided platforms, signing, updates and the first release's scope on 2026-12-20 (the plan's
  decisions 1 to 4), the notices, legal links and wording the same day (decisions 5 to 7), and asked for the newest
  stable Electron (45.8.2) and downloads straight from GitHub Releases. All six steps (EL1 to EL6) are built; macOS
  signing needs the owner's Apple Developer ID and its secrets in the repository.
- **Effort:** human ~4 weeks / CC ~4.5 days, per the plan's table. **Priority:** P1. **Depends on:** Apple Developer ID
  secrets in the repository for a signed, notarized macOS release.

## P1 — What can be built in parallel (analysis of 2026-11-24)

- **What:** Which entries of this file can run as their own Conductor workspace now, and which wait for an owner
  decision. Nothing is in flight: the rounds of 2026-11-22 to 24 merged #33 to #41 (the UI ports, the selection
  fixes, the roadmap pointer, M1, the MCP library with parts of E2 and E3, and the sketch round's fixes). Groups that
  share files are named, so two workspaces in one group run one after the other.

  **UI (`src/ui/**`), each its own workspace:**
  - The view settings stored with the Preferences: perspective, visual style, grid, field of view and auto-ortho
    reset on every reload; `src/ui/viewport/viewSettings.ts`'s load/store seam into `src/ui/prefs.ts` under
    upstream's top-level keys ("Continue the UI port" (4)), S.
  - The rest of upstream's navigation around the free orbit (CHANGELOG "Free orbit and roll"): Orbit around (the
    origin, the point under the cursor, the selection) with its mark, the Roll key and Level View, the navigator's
    orbit and roll arrows, and the trackpad twist; `src/ui/viewport/navigation.ts` and `Viewport.tsx`, M.
  - "Continue the UI port" (3): rename (F2) and the remaining context-menu items (`context_menu.rs`), M. Box selection,
    Select Other and the selection filter landed 2026-12-27 (`docs/plans/2026-12-27-selection-tools.md`).
  - The extrude arrow's rest ("Continue the UI port" (2), the CHANGELOG entry of #34): wheel stepping, the boxes'
    Preferences switch and `merge_regions` for several picked regions, M. To Object, All and Two Sides landed
    2026-12-14 (CHANGELOG "Extrude extents"); the taper handle beside the tip and the face stops are left, S-M.
  - The rest of the UI half of sketch axes and model edges as operands ("Sketch: what the 2026-11-22 round left"; the
    constraint tools pick model edges and corners since 2026-12-22): Dimension to a model edge, a corner or an axis,
    Mirror about `{axis}`, M. Touches `src/ui/sketch/**` and `src/ops/sketchops.ts`, so not beside the sketch-core group.

  **Sketch core (`src/sketch/**`, `src/ops/sketchops.ts`), one after the other:** projecting ellipses and splines
  ("Reference geometry: what the 2026-11-19 port left"); free-form offsets ("Offset: what is not ported yet");
  sketch names matched ignoring ASCII case, `solid.extrude` by name and the profile check with a spline ("Upstream
  changes found at 578451de"); the "Not ported, M or more"
  commits of "Sketch-tool UI commits triaged at 578451de".

  **Solid commands (`src/kernel/**`, `src/ops/cadops.ts`, `src/ops/commands/**`), one after the other:** K1 to K3 of
  the extensions plan (the point-list loft is left; `solid.mirror` landed 2026-12-22; `solid.loft` and `solid.revolve` landed 2026-12-20 with
  slice T3 of the surfaces plan; extrude, fillet and the booleans exist: `solid.combine` and
  the extrude's join, cut and intersect landed 2026-12-13, seam the kernel's `boolean`); K4 (`solid.hole`, landed
  2026-12-18 with both face-point and sketch-point placement); the extrude extents above; ~~M2 (`MeshBody`,
  `MeshSurface`)~~ **Done** 2026-12-20 (see "Mesh bodies: what the 2026-12-20 port left"). M4 (mesh export, `file.save_mesh`) is done for STL
  and 3MF (2026-12-16). Left from its review: the Save As Mesh dialog meshes every body again when only the format,
  units or Files change (keep the print meshes per body and chord while it is open, and stop a per-body run the dialog
  moved past), and a design whose file name is over 200 characters is refused as a multi-body export's `name` (clip it).
  Evidence follow-ups from the outside review: a per-body zip's record names the dialog's params, not each member's
  own call; `project.ts evidence` trusts a record's revision without checking it against the log; adding the index
  does not check the container's entry and byte limits as `addAudio` does; "One per body" with one body writes a
  plain file, not a zip.

  **Runtime and replay (`src/runtime/**`, `src/ops/replay.ts`), one after the other:** "Incremental replay",
  "Sketch edits replay twice and clone the model per step", "get_state payload", ~~"One document's WebAssembly trap
  stops every document"~~ (**Done** 2026-12-30), "One operationId per user action".

  **Extensions (`src/ops/registry.ts`, `src/log/**`, `src/lib/sdk.ts`):** ~~C1 first (components, decision 24)~~ **Done**
  2026-12-18 (`CHANGELOG.md`; unblocks A1–A3, E3's rest, E4–E5, L1–L6); next: what E2 and E3 left (`requires`,
  `release`, opening without the extension, the builder worker; "Extensions, mesh bodies and assemblies"), and ~~A1
  (occurrences and placements)~~ **Done** 2026-12-20 (`CHANGELOG.md`).

  **Agents:** "Exposure-policy eval" and "Live count_tokens run for D12" can run against the MCP server #41 built;
  they change no source.

  **Alone:** stage 2 of the agent interface (every command in the registry) rewrites `src/ops/**`, which the sketch,
  solid and runtime groups edit; run it with none of them in flight, or after them.

  **Stale:** PR #6 (`ungerik/solidcraft-sync-fixes`, sync tooling, open since 2026-11-16) no longer merges; rebase
  it onto `main` after #38's roadmap change, or close it.

  **Waiting for an owner decision:**
  - ~~Follow upstream's shell redesign (#2016) or not~~: decided 2026-12-07, follow it now ("Upstream's shell
    redesign" below).
  - ~~Whether `solid.hole` takes sketch points as positions from its first step~~: done in K4 (2026-12-18), `solid.hole`
    takes both face points (`position`) and sketch points (`sketch` + optional `points`, `flip`, `single`).
  - Where the weekly sync runs, laptop or CI ("Sandbox the upstream build in the weekly sync").
  - One from the `54dafd85` pin move ("Upstream changes found at 54dafd85"): finishing an open sketch implicitly
    (#19654). Whether to port Pierce (#24515) was decided 2026-12-20 (`docs/plans/2026-12-18-3d-sketches.md` Q3: port
    as step P). Point merging (#20489) was decided 2026-12-13, follow upstream,
    and is ported (CHANGELOG "ports at 0d753a90"). The fillet corner default (#20464) settled itself at `0d753a90`:
    upstream's `turn: auto` now mitres first, as NuoCAD does.
- **Why:** Each sketch package ran in its own workspace and the merges still left combinations nobody owned; naming
  which files each group holds keeps the next parallel round from colliding the same way.
- **Context:** Several agents edit this file at once; a new workspace should name the entry it takes in its first
  commit here, so the next agent reading this file sees it taken. Recommended next round, one from each group: the
  view settings in the Preferences, projecting ellipses and splines, and
  incremental replay. Rewrite this entry when a round merges.
- **Effort:** none itself; per item as named. **Priority:** P1. **Depends on:** nothing.

## P2 — Commands for agents with interfaces of their own: what is left

Plan: `docs/plans/2027-01-01-agent-command-interfaces.md`.

- **Timeline groups are not drawn in the app.** `timeline.move_to_group` keeps them in the design and `document.inspect` lists them;
  the timeline bar shows their features without a frame. Upstream folds a group into one icon.
- **Saved views have no place in the app.** `view.save`, `view.list` and `view.delete` are for agents; upstream has a Named Views folder in
  its browser. `view.rename` is not built. `browser.show_hidden_at` has no gesture in the app either.
- **`view.frame` and the mouse.** The standard views, Home (including the compass's Home button) and the pictures agents take follow the
  design's frame. The compass's axis tips stay on the world's axes; orbiting by mouse still turns about the world's Z, and the library's
  viewer and the gallery's thumbnails keep the world's axes.
- **The analyses have no picture in the app.** `inspect.curvature_map`, `inspect.draft` and `inspect.accessibility` answer in numbers;
  upstream colours the faces in its view.
- **`document.certify_geometry` only samples** a surface turned from a spline and an offset of a free surface that shares no base with it,
  and a blend at a tolerance near what OCCT builds blends to (some µm) stays `indeterminate`. Proving those needs exact patches of turned
  surfaces from the kernel (`kernel/occt/shim/nets.cpp`). Joints of a fillet's faces at a corner patch are covered by their seams, not by
  a radius.
- **Joints have no place in the app.** Joining, dragging by joints, Solve Joints and the saved positions are for agents; the app shows the
  parts where they stand, and its Move refuses what would open a joint. Whether an edit should solve joints by itself is open (the plan).
- **What joints don't do yet:** links between joints (gear, screw, rack, cam), upstream's relations (parallel, tangent, point on line),
  offsets and expressions as values. `component.paste_new` and solidcraft files leave joints out; those of an inserted design stay in its file and can't be moved here.
  `inspect.sweep_clearance` slides along a line alone, `inspect.parameter_variants` does not say which joints a value opens (`edit.try` does),
  `occurrence.drag` does not look at collisions, and at most 64 parts or rigid groups move at once.
- **Linked designs for agents in the browser app.** It reads no folders and writes no file but its own, so `component.edit_in_place` takes
  only `destination: "here"` there and `inspect.where_used` is refused. The app has no button for either; its person opens the linked design.
- **Fitted sections have no place in the app.** `sketch.fit_curves_to_section` is for agents; upstream has it in its Reference menu. It does not
  guess the smooth shape behind a coarse mesh: a round of fewer than 15 facets stays straight lines.
- **Replacing a sketch's contents has no place in the app.** `sketch.replace` is for agents; upstream has it in the sketch's menu. It takes no sketch
  of another file (`component.paste_from_design` brings it in first) and none with 3D curves, and the expressions inside the edits of a
  `sketch.group.open` step come along as numbers.
- **What work across designs does not do yet:** edit a design linked inside the linked one in one go, bring mesh bodies over as a result,
  or read solidcraft's own files in `inspect.where_used`.
- **`solid.loft` takes no connectors, end angles or strengths**, so `solid.loft.handles` has none to report.
- **Design-file write lock timeout (`LOCK_HELD_MS`).** A writer that is stopped for more than ten minutes exactly between its last look at
  a design file and replacing it undoes what another program saved meanwhile (`src/mcp/files.ts`).
- **Joint solver barred-angle limit.** With more than four angles barred the shorter way in one connected chain of joined parts, the
  solver may refuse a call rather than try every combination (`MOST_WAYS` in `src/ops/joints/solve.ts`).
- **`get_operation` after reopening.** Once a design is closed and reopened, `get_operation` keeps only the status and revision of a
  change, not its result body.
- **Tiny rotations reported as zero.** A turn below about `1e-6` degrees is reported as `0`.
- **Lateral offset precision on curved faces.** Against round and free faces, `document.certify_geometry` tells how far a place lies aside
  of the other face only as closely as the answer's `why` states (the margin grows with the distance and with how sharply the face bends).

## P1 — Continue the UI port (milestone 1, guide §16)

- **What:** The app shell and the pilot commands' UI landed 2026-10-20 (`src/ui`, ported from `crates/ui-egui` at `e9b1a077`), and the sketch tools the same day (lines, circles, arcs, points, constraints, dimensions, profiles). Dragging points and curves (`sketch.drag`) landed 2026-11-15. Next, in order: (1) the rest of the sketcher (snapping a dragged point on release, `drag_snap.rs` as `sketch.drag`'s `constraint`, and the material-point grab of a line, LineGrab, landed 2026-11-16; Extend for arcs, two curves and into empty space, with its preview, 2026-11-17; Break at a shared end and Trim along a path (`sketch.trim.path`), with the Trim drag, 2026-11-18): fillets and chamfers of lines that share no end, of a whole line and of arc corners (line corners, chamfers and the rounded rectangle landed 2026-11-16; the rest 2026-11-18), the rest of `profiles.rs` (splitting crossing curves into profiles, with `{point}` picks, landed 2026-11-17; the 1e-4 mm end-to-end joins and tangent joins held by point-on-curve constraints (#14256) landed 2026-11-18, and the loose-end markers the same day), the construction drawing mode and line types (Normal and Construction landed 2026-11-18; Centerline and Infinite wait for those line types), and sketch axes as constraint targets (landed 2026-11-22 in the core, with model edges as operands; the UI half is in "Sketch: what the 2026-11-22 round left" below; the overlay's `paramsSchema` for the sketch vocabulary landed 2026-11-18); (2) the extrude arrow manipulator and its canvas value box (`canvas.rs:378-587`; ported 2026-11-22 in #34 for One Side, Reverse and Symmetric: what waits for To Object, All, Two Sides and the taper, and the face stops (#2398), wheel stepping and the boxes' Preferences switch, is in its CHANGELOG entry; the arrow's base for several picked regions still differs from upstream's until `merge_regions` is ported onto the outlines: collinear sides are not rejoined at a shared edge's ends and a picked island is not cancelled against its hole); (3) rename (F2) and the remaining context-menu items (`context_menu.rs`; box selection, Select Other and the selection filter landed 2026-12-27); (4) perspective, visual styles and the nav-bar settings (`viewport.rs:3580-3693`; landed 2026-11-22 from 578451de in #37, the settings in memory behind `viewSettings.ts`'s load/store seam; storing them with the Preferences of `src/ui/prefs.ts` under upstream's top-level keys (`perspective`, `auto_ortho_faces`, `visual_style`, `grid`, `perspective_fov`) is next, as they reset on every reload until then; ground shadow, ambient occlusion, the graphics preset, origin axes across the view, view angles, the tool at the cursor and the agent cursor wait, listed disabled in the View menu); (5) saving and opening a document (the log; landed 2026-11-18 as File › New, Open, Save and Save As with the `.nuocad` project file), and Preferences that persist (landed 2026-11-22 in #35: `src/ui/prefs.ts`, a host's storage through `mountNuoCAD`); (6) styled tooltips and the Ubuntu font upstream renders with.
- **(6) landed 2026-11-22** (#36): the UI rendered in Ubuntu Light, egui's default face that upstream renders with (later replaced by IBM Plex on 2026-12-07 and T3 Code's Inter stack on 2026-12-21), and every tooltip shows in egui's popup frame with its timing and placement (`src/ui/tooltip.ts`).
- **Why:** The owner's order is a human-usable app before any AI workflow (uc4c); the user could not sketch by hand until (1) landed. The eight sketch packages merged 2026-11-21 and milestone 1's checks pass (guide §16); what the merges left was fixed on 2026-11-22 (#31) and what that round left on 2026-11-23 (#40), except the UI half in "Sketch: what the 2026-11-22 round left".
- **Pros:** Each step is a slice a person can test in the browser.
- **Cons:** (1) is core work as well as UI work; the porting guide's §8 governs it.
- **Context:** Specs of the upstream UI, written from the egui source with receipts, are in the session notes (`.context/solidcraft-ui/specs/`, not committed). Known differences from upstream are noted where they occur: the timeline does not roll back while a feature is edited (the preview replays the whole path instead), disabled toolbar icons are dimmed (upstream does not dim them), dimension texts cannot be dragged (`sketch.dimension_text`), glyph icons use the toolbar's colour roles rather than `glyph_text`, and values are numbers (no expressions or parameters).
- **Effort:** human XL / CC L. **Priority:** P1. **Depends on:** nothing.

## P1 — Extensions, mesh bodies and assemblies (the plan)

- **What:** `docs/plans/2026-11-18-extensions-mesh-assemblies.md`: an extension SDK with two delivery routes (a signed zip, or an embedding app), extension steps that own ordinary generated steps in the log, `MeshBody` and `MeshSurface`, assemblies, and what Wingwright Studio waits for at each step. Three steps waited for nothing: E1 (packaging, done 2026-11-22: `docs/library.md`; the first release, `v0.1.0`, tagged 2026-12-20), M1 (`BodyMesh` renamed `Tessellation`, `tessellate` takes a purpose; done 2026-11-23, #39) and S1 (spline curves, done: see Completed). E2 (the step registry) and E3 (builders) are partly done with the MCP library (#41, 2026-11-23; the plan's table says what is open). M2 (mesh bodies), M3 (mesh import) and M5 (tessellated STEP, `file.stl_to_step`) are done (2026-12-20, below); M4 (mesh export) is done for STL and 3MF (2026-12-16); K4 (`solid.hole`, simple/drilled/counterbore/countersink, ISO 273 clearance + screw-head recesses, cosmetic tapped holes, sketch-point placement and Hole dialog) is done (2026-12-18). **C1 (components, decision 24) is done** (2026-12-18, `CHANGELOG.md`: component tree commands, `component` on non-root `op` entries, active component session state, single-component scoping, extension `component: "own" | "active"`, browser component tree), unblocking assemblies (A1 to A3), the rest of E3/E4/E5, and part libraries (L1 to L5). Part libraries were added to the plan 2026-12-01 (owner's decisions 25 to 38, its section "Part libraries", steps K4 and L1 to L6): stock parts and assemblies browsed, inserted and swapped, with mating features, fasteners and a bill of materials; K4 (`solid.hole`) and L6 (`sketch.sweep`, planar linkage motion check) are done (2026-12-18), L5 (the bill of materials: part properties and `assembly.bom`, without part records) is done (2026-12-20), L1 to L4 remain. A2 (references across components) was designed 2026-12-20 with the owner's decisions 61 to 63; its part that needs no placements (reads and named writes across components, `component.delete` keeping the steps other components use) was built 2026-12-20, with the STEP case (a part in another component built on an import's faces; `tests/step-cross-component.test.ts`). The frame mapping, the occurrence path and the resolved transforms were built after A1, 2026-12-20 (the plan's "Frames, as upstream at `b01cd951`"). Design properties in exports (owner, 2026-12-20): 3MF CreationDate/ModificationDate and `partnumber`, STEP product data both ways and the STEP header's time stamp are built. A3 (linked files) is planned (2026-12-20, decisions 54 to 57, section "Linked files (A3)"): A3a, linked STEP files with Update Links, faces matched by geometry when a file changes and the copy kept when the file is gone, is built (2026-12-20, "A3a as built"); A3b, linked designs with parameter values (plus `component.link_mode`, `.extract`, `.copies`, `.replace_with_link` and `file.package`), is built (2027-01-01, "A3b as built"; decision 67 changed 2027-01-01), with the app's Insert Design… dialog, `requires` extensions and matching faces inside a nested STEP import left.
- **Holes: what K4 left (2026-12-18):** `solid.hole` refuses `ease_out` (a runout, see "Coils and threads: what is left"), `far` (far-side counterbore/countersink seats), `bridge` (3D-print counterbore bridge layers), `references` (edge/vertex offset placement) and `measure_from` (`position` vs `entry_face`).
- **Occurrences: what A1 left (2026-12-20):** a 3D point picked on a placement away from the design's origin reaches a command in world coordinates, where the command reads it in the active component's frame: a sketch on a face and every pick by reference are right, a picked 3D point in a placed component (a hole's position, a canvas's corners, an emboss handle's drag) is offset by the placement. The Coil and Thread dialogs take it into the component's frame first (`pickFrames` in `src/ui/dialogs/frames.ts`, 2026-12-22); the others are to do the same. A selection holds a body's name and not the placement it was clicked on, so a coil started with a face selected goes to the first placement (a face picked in the open dialog keeps its own). `component.move_features` (and `browser.reparent` of features) refuses to move features between components that stand in different places, or out of one placed more than once: a feature's numbers are in its component's frame, and upstream rewrites them; bodies move there since 2027-01-01 (a move in the source's frame, then the transfer). `component.paste_new` copies moved work as upstream (Paste New of moved work, steps PN1 to PN6 of the extensions plan, built 2026-12-21) and leaves: an extrude up to a face or corner made outside is brought into the copy only within one frame (upstream moves its To pick by the frame change; across frames it is frozen), a move made outside the copied component, which is frozen into the copy (upstream brings it in as a step; see "Moving and mirroring bodies"), and upstream's Paste from another design and into an existing component (`component.paste_new` takes neither), and `component.mirror` refuses `follow: false` (every mirror follows its source). The Move dialog takes typed values; upstream drags a gizmo. Every placement action in the browser runs a registry command, so none waits for agent parity. The overlap, clearance and gap checks and the requirements see every placement (a further one by its world name, "Block (Bracket:2)", its whole occurrence path for a nested part); a side of `exclude_pairs` or of an intended contact names a body, not an occurrence, and a requirement names a body and holds over all its placements (one placement cannot be named). STEP assemblies (built 2026-12-20, the plan's "STEP assemblies (after A1)") leave: colours, the occurrences' names from the file (NuoCAD numbers them), MAPPED_ITEM placements (such a file comes in flat, with a warning), upstream's rigid group around an import, and a product with both bodies and components, which the export writes as a part of its own name inside it (XCAF). Not started: `occurrence.enable`, `capture: false`, `until_contact` (`occurrence.drag`, Capture Position and joints landed 2027-01-01).
- **Why:** Wingwright Studio moves onto NuoCAD (`docs/design.md`, phase 3), its wing builder as the first extension.
- **Pros:** One mechanism serves Studio, other tools and user scripts.
- **Cons:** Schema 2 of the log, a public SDK and a UI interface, while the UI still follows upstream.
- **Context:** The plan's "Open, with a recommendation each" lists what the owner has not decided, first of all whose app shell a Studio user sees. The companion plan is `docs/studio-on-nuocad-plan.md` in `ungerik/WingwrightStudio`.
- **Effort:** CC XL in all; per step in the plan's table. **Priority:** P1. **Depends on:** nothing; the construction-replay PR (#14) it builds on is merged.

## P2 — File storage

- **What** remains from the [file storage plan](docs/plans/2026-12-21-file-storage.md)
  1. **Agent access**
     - `project.screenshot.add`, `project.screenshot.list`, `project.screenshot.remove`, `project.screenshot.set_preview`,
       `project.screenshot.set_auto_preview`: screenshots live in sidecar `screenshots.jsonl` + `assets/<sha256>.png`
       (outside `log.jsonl`) and currently have UI buttons in `SaveDialog` and library helpers in `src/project/screenshots.ts`,
       but no MCP registry commands yet. Reason: deferred to keep `file.save` / `doc.open` directory support focused and
       keep sidecar-editing MCP commands aligned with voice-note (`audio.jsonl`) MCP design.
     - `storage.list`, `storage.preview`, `git.status`, `git.branches`, `git.history`, `git.load_commit` and remote
       saves need a host-controlled list of destinations. The host holds the credentials and should decide where an
       agent can send a design. The library already exposes listing, previews, branches, history and opening a commit.
       MCP storage operations cover local files and folders.
  2. **Signing in and storage hosts**
     - Google Drive shows only the designs NuoCAD saved there. Opening one that got there another way (shared by someone,
       uploaded by hand) needs the Google Picker, whose API the owner's project has on (project number 507501471954); it
       wants an API key restricted to that API and NuoCAD's addresses, and a script from Google the desktop app's policy
       would have to allow.
     - Google Drive in the browser asks to connect again each hour: renewing needs a client secret, so a server.
     - GitHub in the browser takes a personal access token: its token endpoint answers no web page, so a sign-in there
       needs a server.
     - Signing in is UI-only: an agent can't sign in as a person, and gets no tool that would show it a token.
     - An S3-compatible server at an address of its own can't be reached from the desktop app, whose policy names the
       hosts the page may reach (`STORAGE_HOSTS`, `src/electron/appFiles.ts`). Its requests would have to go through the
       main process, for the endpoint the user typed only.
  3. **Native thumbnails and folder icons** belong to `feat/os-thumbnail-providers`. File managers need their own
     providers to show the preview inside a zip. Folder icons must stay out of Git.
  4. **Saving and opening in the app**
     - Show local Git and GitHub history so a user can inspect or recover an earlier design without writing code.
     - Show previews for Dropbox, Drive, OneDrive and S3 in Open. Fetching every zip for a thumbnail would
       download whole designs just to tell them apart.
     - Autosave (built 2026-12-30, the plan's 2.7) keeps no copy in two places. `nuocad-mcp` without the app holds its
       design in memory only, so what an agent did not save with `file.save` is lost when the process ends. An app that
       embeds NuoCAD gets no copies either: `startAutosave` runs in `src/ui/main.tsx` only, and a mount option would
       need to say where the host wants them.
     - The copy autosave keeps leaves out the record of the current sitting (view, picks and dialogs), so a design recovered after a
       crash has no session track of the time before it.
     - A browser download counts as saved even when the user cancels it, and autosave then removes the copy (Save in
       browsers without `showSaveFilePicker` behaved so before).
     - Save does not check whether a local file changed on disk since it was opened (from before; recovering does check).
     - Opening a design from a link (`openLinked` in `src/ui/file.ts`) does not refuse when an agent changed the open
       design meanwhile, as Open and Recover do (from before).
     - The recovery window can show a wrong number of steps for a copy written during a replay, because `writeCopy`
       reads the replayed prefix's step count while writing the open design's full log.
     - With autosave off or failing, another tab can offer the old copy of a design that this tab recovered and has not
       saved.
     - Add WebDAV for self-hosted storage and network drives. Add GitLab and Forgejo so users of those hosts can
       commit directly from the app. Each needs its own connection and conflict handling.
     - Write a user guide for saving and opening. Walk through choosing a destination, connecting, recovering from
       a conflict and moving to another place. The README gives only a quick start.
  5. **Local Git folder saves** (`src/storage/git.ts`)
     - A folder save that stops halfway (for example on a full disk) is refused with `Conflict` on the next try until
       `force: true` is passed; nothing is lost. Reproduce: fail `saveDirectory` after it writes `log.jsonl` and before
       `LocalGitBackend.save` records the uncommitted digests, then retry `save` without `force`.
     - As before, an uncommitted `log.jsonl` ignored and then edited by hand can be replaced by another variant.
       Reproduce: after a failed pre-commit hook on a folder save, list `log.jsonl` in `.nuocad-ignore`, edit
       `log.jsonl` by hand, and call `save` with another variant and no `previous`.
  6. **Deployment order**. Merge two versions close together and verify that both publish and deploy in order.
     The queue in `.github/workflows/deploy.yml` should leave the newest site live even when builds differ in duration.
- **Priority** P2. **Effort** S–M per item.

## P3 — Input follow-ups for the embedded design viewer

- **Orbit modifier.** A host that sets `free_orbit_key` to Alt or Ctrl gets the style switch in Orbit mode,
  but not on the default left drag. Have `ViewerSurface` use the viewer's orbit binding for both the drag and
  the modifier check. Cover both keys with a drag test.
- **Pinch zoom.** The library guide should specify a trackpad pinch. The viewer handles wheel gestures and
  does not measure the distance between two touchscreen contacts.
- **Editor shortcuts.** When Space is bound to voice notes in an adjacent editor, its key release can be
  swallowed before a focused viewer control activates. Ignore idle releases in the viewer while preserving
  the release that ends an active hold.
- **Windows.** Check whether middle-button pan starts browser autoscroll on a scrollable host page. If it does,
  cancel the browser's default action for that press.

## P2 — Address an embedded read-only viewer from MCP

- **What** — For E8 (embedding viewport components), allow a host to opt a `DesignViewer` instance into the existing
  view tools for camera, display settings and captures. See “Reusable components for embedding apps” in the extensions plan.
- **Why** — The host supplies an independent snapshot and can mount several viewers. The app's MCP session has no
  way to identify which one it may control. The host needs to provide that association and remove it on unmount.

## P2 — References across components into a placed component: what the frame mapping leaves

- **What:** step A2's frame mapping, occurrence path and recorded frames are built (2026-12-20, "Frames, as upstream at
  `b01cd951`" in `docs/plans/2026-11-18-extensions-mesh-assemblies.md`). Left: upstream's `author_path` (the reader's own
  placement taken from the activated occurrence when the reader's part is placed more than once; NuoCAD reads from
  the reader's first placement, so a frozen frame of a part placed twice is taken at its first placement), a canvas's
  face picked by a point and a hole's direction inferred at a point (both look only at the step's own component's
  bodies, as before), and A1's typed or picked 3D points in a placed component (see "Occurrences: what A1 left": a UI
  conversion, not the picks the frame mapping resolves).
- **Why:** upstream's author placement is session state (the activated occurrence) that NuoCAD's steps do not record.
- **Depends on:** nothing.

## P2 — References across components: what the 2026-12-20 review left

- **What:** non-blocking findings of the pre-landing review of step A2's first part (references across components,
  `docs/plans/2026-11-18-extensions-mesh-assemblies.md`, decisions 61 to 63), each to reproduce and fix or confirm:
  (1) the app does not show the kept-steps warning of Delete Component (`deleteComponent` in `src/ui/actions.ts`; an
  agent gets it in the result: parity the wrong way round); (2) Hole, and Emboss or Engrave without a face, are enabled
  in a component with no body when another component has one, but the call the dialog sends is refused ("no body to
  drill"): send the picked body as `targets` or scope the disabled reason; (3) a hole that stops at a point on another
  component's body records the point, not the face (`holeDirectionAt` still filters by component); (4) moving a kept
  step (one in a deleted component) with `component.move_features` succeeds and does nothing: refuse it; (5) a
  delete's `users` can also count components that only use steps an earlier delete kept; (6) `usedFromOutside` does
  quadratic work per delete per replay.
- **Why:** each gives a silently wrong or confusing result; none loses geometry.
- **Depends on:** nothing.

## P2 — STEP: what the 2026-12-20 port left

- **What:** STEP export and import landed (steps X1 and X2 of `docs/plans/2026-11-18-extensions-mesh-assemblies.md`,
  `CHANGELOG.md`), and with A1 STEP assemblies both ways and `structure: products` on export. Left: materials both
  ways (colours landed with AP3); `names: solid|product|instance`; opening a STEP file as a new design (`doc.open`); IGES (the
  OCCT build reads STEP only). The product data (part
  number, project, description, revision), the header's time stamp, and one product per component (step A1) came 2026-12-20.
  Also: the assembly reader (`src/ops/stepAssembly.ts` `scan` without `inner`) skips an instance with a comment between its
  number and its type (`#5=/* inch */(`), so an assembly whose length units are written so comes in as separate bodies at the
  right size, without its components. No program is known to write that; reading it needs a mark on the import, or saved
  designs would come apart differently (found in review 2026-12-30).
- **Why:** Parts from suppliers and other CAD come as STEP assemblies with colours; a flat import loses which solids
  are one part.
- **Depends on:** nothing.

## P2 — Mesh bodies: what the 2026-12-20 port left

- **What:** mesh bodies, mesh import and conversion landed (steps M2, M3 and M5 of
  `docs/plans/2026-11-18-extensions-mesh-assemblies.md`, `CHANGELOG.md`). Left:
  - `mesh.convert`'s `method: reconstruct` (primitive fitting) and `repair`, and upstream's recognition of straight
    extrusions; `mesh.reduce` and `mesh.section_stack`.
  - OpenUSD files, `geometry: exact`, `origin` and `crease_angle_degrees`.
  - Clearance and interference skip a pair with a mesh body (listed in `unchecked`, with the reason): OCCT measures
    distance between solids only.
  - The app's Edit Feature on a mesh import (an agent amends `units`, `gap` and `up`; the app refuses the edit).
  - Agent parity: the Insert Mesh dialog's preview (each mesh's kind, size and triangles for a unit and gap, before
    anything lands) has no read an agent can call; an agent inserts, reads the result's warnings and undoes.
    A read (`file.preview_mesh`, NuoCAD's own) would close it.
  - An app command for `file.stl_to_step` (upstream's File › Convert STL to STEP, two file pickers and a unit).
  - nuocad-mcp's `file` tool writes no `file.stl_to_step` output (it writes `file.save_mesh`, `sketch.export_dxf` and
    `file.export_step` to a `path`): the read refuses `output` and returns the STEP text as `data`.
  - An insert reads the file twice: the builder's `meshFile` call leaves `units` out for a 3MF or glTF and the
    generated `file.import_mesh` steps record it, so the replayer's cache keys differ (`src/ops/replay.ts` meshFile).
    Key the cache by the unit and up axis the import took.
- **Why:** scans and downloaded parts come as meshes; reconstruct turns them into editable features.
- **Effort:** CC L for reconstruct, CC S to M for the rest.

## P2 — Blender files and imported materials: what step E10 left (2026-12-28)

- **What:** `.blend` import, materials and images on imported meshes, and file formats as extensions landed (step E10 of
  `docs/plans/2026-11-18-extensions-mesh-assemblies.md`, "Blender files", "Imported materials", "File formats"). Left:
  - **An installed Blender converts what the reader leaves out** (other modifiers, Geometry Nodes, curves, text): run it
    in the background with the file's scripts off and take the `.glb` it exports, in the desktop app, the MCP server and
    the bridge. Needs a computer with Blender to try it on; none was at hand. Effort: CC M.
  - Modifiers worked out here next, by how often models have them unapplied: Bevel, Armature (the rest pose is shown),
    Curve, Boolean.
  - Materials on import from OBJ (`.mtl`) and 3MF (`basematerials`, textures): both come in without colour today and are
    dropped silently without a warning.
  - A second set of image places (`TEXCOORD_1` or a different texture transform on part of a material's images in glTF,
    left out with a warning), and glTF clearcoat and sheen material extensions.
  - Decoding WebP (and AVIF) images without a browser: in headless agent pictures, 3MF mean colours and combining WebP
    images in Blender materials, only PNG and JPEG decode without a browser today (WebP and AVIF show plain colours
    there, with a warning).
  - KTX2 (Basis) images in glTF: their surfaces keep a plain colour, with a warning.
  - 3MF export writes one mean colour per material, not the image.
- **Why:** downloaded models come with these; most are left out with a warning that names them (OBJ and 3MF materials,
  clearcoat and sheen are dropped silently).

## P3 — Blender TIFF image edge cases (`src/extensions/blender/imageHeaders.ts`, 2026-12-28)

- **What:** Five rare TIFF edge cases left open from the step E10 review:
  - A badly damaged Group 4 fax image takes long in three.js's decoder (32 KB of zeros takes about 1.9 s, growing with
    the square of the input size). Reproduce by decoding a Group 4 fax TIFF whose strip is 32 KB of zero bytes through
    `images.ts` and `imageHeaders.ts`.
  - Fill order 2 (`FillOrder = 2`, tag 266) is read wrongly for unpacked and PackBits images, matching three.js's
    UTIF.js behaviour (NuoCAD reverses bits for LZW and Zip only). Reproduce with an unpacked or PackBits TIFF that sets
    tag 266 to 2.
  - An LZW-compressed TIFF with thousands of strips takes about 0.3 s more because `unpackLzw` allocates its lookup
    tables anew for each strip. Reproduce by passing a multi-thousand-strip LZW TIFF to `checked("tiff", bytes)`.
  - An LZW strip or tile that ends before its picture is full leaves the rest black without a warning, matching
    three.js's behaviour. Reproduce by cutting the packed bytes of an LZW strip short before calling `checked("tiff", bytes)`.
  - ThunderScan-compressed TIFFs (compression 32809) are left out with a warning although three.js can read them,
    because `TIFF_PACKINGS` omits 32809. Reproduce with a TIFF whose compression tag (259) is 32809.
- **Why:** Rare in real Blender textures; addressing them avoids slow decodes on malformed fax streams and improves
  compliance for uncommon TIFF encodings.
- **Effort:** CC S.

## DONE (2026-12-20, step A3a) — STEP: carry references across a changed file

- Built as step A3a (linked STEP files) of `docs/plans/2026-11-18-extensions-mesh-assemblies.md` (decision 55; "A3a as
  built"): `component.apply_link_update` matches an import's parts, placements, bodies and faces, old file against new,
  and rebinds each reference it found again in the same unit; an amend of the import's `path` goes through it too.

## P2 — Linked files: what step A3a left (2026-12-20)

- **What:** A3a (linked STEP files) landed (CHANGELOG "linked STEP files"). Left:
  - **A3b, linked designs,** built 2027-01-01 for agents ("A3b as built" in the plan). Left of it: an Insert Design… dialog, and
    Extract and Replace with Link in the app's component menu (M); the linked design's extensions in `requires` (waits for that
    header); references to faces of a STEP file imported inside a linked design, which become conflicts when that import
    reads another file: match them old file against new as step A3a (linked STEP files) does for a design's own imports, by
    the sources decision 67 keeps (M).
  - **The app's Update Links** leaves out, as smaller than the plan: a picker for a link with no handle inside Update
    (a browser allows one picker per click; Relink… does it), and an in-viewport conflict-picking flow beyond opening
    the conflicting step's editor (`Pick again…` in the report opens it). S each.
  - **Agent parity in the app:** an agent on the app's Agent access sees `component.links`' host fields (found,
    changed, state, reason) and runs `component.update_links` for files whose browser handle is already granted without
    prompting, but cannot run `component.relink` (refused `Unavailable`) or grant ungranted handles: a browser gives a
    page no file by its path and opens its file picker or permission prompt only on the person's click. The MCP server
    runs all of them. (Browser limitation, not fixable in a web page; an Electron edition can read paths directly.)
  - **`component.links` for an import whose own component is gone** falls back to the root component when A2's
    `component.delete` keeps the import alive because another component uses its bodies (decision 63). `component.break_link`
    now handles a single orphaned import via `root`, but `component.links` and multi-orphan disambiguation (`chooseLinks` /
    Update Links) still need dedicated handling and tests. S.
  - **References that do not follow:** a reference by index its step recorded no role for (a fillet's edge picks
    follow), an `edge:<k>`, and a bare face role with two changed imports behind it stay conflicts ("A3a as built"). A
    face split in two or two merged are not found, by design. S to M each, if a fixture asks for it.
  - **A test of the part numbering on a first update:** the fix that moves new part and placement numbers past the
    old ones when an import has no maps yet has no test; no fixture found so far makes them clash. S.
- **Why:** linked files are how a supplier's revised part comes into a design, and a design of one's own.
- **Effort:** see each.

## P2 — Parameters: what the 2026-12-20 port (step P1) left

- **What:** step P1 of `docs/plans/2026-11-18-extensions-mesh-assemblies.md` landed (CHANGELOG "parameters and
  expressions"). Left, each small unless said:
  - Values that take no expression yet (decision 49 chose the registry's numbers and the tools' main fields): sketch
    coordinates, sketch pattern counts and spacings, emboss and engrave offsets, canvas values, `sketch.offset`'s `param` and
    `param2` (still refused "parameters are not ported yet"), `sketch.slot.arc`'s `width` and `sketch.circle.tangent`'s `radius`
    (a `sketch.dimension` takes the expression), and the extrude dialog's other boxes; each is one
    `HAND_FIELDS` line in `src/ops/exprFields.ts` plus its overlay schema and ledger note, S each.
  - `part_number_expression` (`document.metadata.set` and `component.metadata.set`), a `bom_quantity` that names a
    parameter (`src/ops/partprops.ts` `amount` evaluates without them), and `sketch.inspect`'s parameter fields, now
    portable (the bill of materials, step L5, landed beside P1 and still refuses them), S each.
  - Upstream's `sketch.toggle_driven` `name` (name a dimension as it is switched), S.
  - A dimension whose expression comes to a negative value keeps the side its step recorded: a value edit typed negative
    flips, an expression changing sign later does not (replay.ts `dimensionValued`), S-M.
  - A new dimension with a negative value on a line's middle moves the middle alone before the solve, as upstream does, so
    the solver may pull it back to its line: a straight distance or one to a line often leaves it on the old side, bent out
    of its length and direction (now and then a rectangle's corner too); `horizontal` and `vertical` turn it over. An amend
    tries taking the line along when that happens (`placeFreeSide` in `src/sketch/negativeDimension.ts`) and is refused
    where the shape still holds the point. As the first try of a new dimension that (tried 2026-12-24) refuses valid
    values on a polygon's or slot's side and turns lines with a shared end the wrong way, M.
  - A new straight distance or one to a line, a formula or a parameter that makes one much smaller than it was drawn can
    take the point past zero to the other side, as upstream's can. A point at (60, 45) dimensioned `distance` 3 from the
    origin lands at (-1.7, -2.5), and one at `w` = 75 does when `w` becomes 3. Only an amend of the dimension checks the
    side and starts the point at its size there (`onKeptSide` in `src/ops/dimensionAmend.ts`), S-M.
  - A straight distance turned over by an amend can land across the way it stood instead of straight back, where a shape
    holds the point: a rectangle from (10, 10) to (40, 30), `distance` 20 from the origin to its first corner, amended to
    -20 puts that corner at (10.8, -16.9), as in v0.4.0. It counts as turned over as soon as it runs back at all
    (`wayKept` in `src/ops/dimensionAmend.ts`), S.
  - A parameter name past 64 bytes is refused with "parameter names are at most 64 characters"
    (`src/ops/expr.ts`, upstream's words), though an ä counts as two, S.
  - `parameters.group.rename` on a namespace can make its parameters' names longer than the 64 bytes a new name may have,
    as before; they go on working and take new values, S.
  - `ops.parameters.preview` runs no extension builder, so extension steps keep what they generated in a preview, S-M.
  - A read that looks up another step's values in `doc.folded` gets an extension or registry step's expression as its
    text (`evaluatedView` in `src/ops/cadops.ts` evaluates only the hand-written tools' fields, `HAND_FIELDS`), so a
    read multiplying them, like `docs/library.md`'s `my.parts/area`, comes to NaN. Giving reads numbers there must keep
    the texts the parameters' own reads (`parameters.users`) find their readers by, S-M.
  - The Parameters window's missing parts (upstream `params_dialog.rs`): the Named / Dimensions / Key parameters
    views, groups shown and edited (`parameters.group.*` are calls only), sorting and filtering, held changes with Apply
    and Cancel, sliders, the dependency graph, and completion under the expression boxes (`parameters.complete` is
    ported), M.
  - `a = 30` typed in an angle dimension's box is refused ("expected an angle, got a length"): the definition's
    parameter takes mm, as a bare number does, before the dimension's kind is known. Its unit could come from the
    dimension it is typed in, as a hand-written tool's angle field gives its own (`a = 30 deg` works today), S.
  - Automatic `d1`, `d2`, … names stay out (decision 51, owner 2026-12-20); revisit only if the owner asks.
- **Context:** owner decisions 48 to 53 (2026-12-20) in the plan's "Parameters" section.

## P2 — Appearances: what AP1 to AP3 left (2026-12-20)

- **What:** Steps AP1 (appearances core, viewport, Appearance dialog), AP2 (3MF colours) and AP3 (STEP colours both
  ways) of `docs/plans/2026-11-18-extensions-mesh-assemblies.md` are built. Left: (1) a STEP file whose faces the
  kernel's reader heals into another face count comes in without its face colours (faces are matched by their place in
  the solid's shells; matching them by geometry would keep them); (2) the paint and pick-up tools in the viewport (`appearance.paint` and `.pick_up` answer as reads; the
  Appearance dialog applies looks now), copy and paste of a look from the browser's context menu, and the browser's
  swatch beside a body with a look; (3) favourites kept between sessions (`appearance.favorite` answers but nothing
  stores it); (4) the gallery thumbnail (`src/runtime/thumbnail.ts`) and the demo picture in the theme colour, not the
  looks; (5) the `library.*` namespace and PBR finishes, out of scope by decisions 58 and 60. Found in the 2026-12-20
  ship review and left open: (6) the viewport makes fresh position and normal buffers for each colour group of a body
  (`src/ui/viewport/scene.tsx`), so a body of many face colours (an imported STEP file can bring hundreds) uploads its
  mesh once per colour; one geometry with groups would share it; (7) the file's face colours are matched to faces by
  their place in the shells and the face count alone, so a reader that keeps the count but reorders faces would put
  them on the wrong faces (a check by each face's centre would catch it); (8) `MAX_OVERRIDES` is checked when a command
  runs, not when a file opens, and a face look costs kernel reads per face on every replay, so a hand-made file with a
  very large number of look steps would replay slowly; (9) the headless renderer (agent pictures) draws see-through
  faces in mesh order, not back to front as the viewport does; (10) OCCT's reader takes no body whose name holds two quotes
  in a row (written `''''` in the file; one quote, parentheses and commas read fine), so a STEP export of one cannot be
  brought back in (measured 2026-12-20; a limit of the STEP port on main, not of the colours); (11) a copy's look can change
  when a sketch is opened again (found 2026-12-27): a copy takes the look its source has when the copy is built, and
  opening the source's sketch again builds both after every look given since. To reproduce: extrude a bar, pattern it to
  two, make the first bar red, then open the bar's sketch and finish it unchanged. The second bar turns red too.
  Materials take effect in the log's order at the end of a replay (`materialsAt` in `src/ops/replay.ts`); looks of bodies
  and faces could do the same.
- **Why:** A person can colour bodies and faces now and send them to a slicer and to other CAD in colour; the quicker
  tools are next.
- **Context:** `CHANGELOG.md` "Appearances"; the plan's "Appearances (AP1 to AP3)".
- **Effort:** the tools S each; face matching by geometry CC M. **Priority:** P2.

## P2 — Materials and mass: what the 2026-12-27 port left

- **What:** NuoCAD calculates mass from volume and material density, unless a body is given its own mass with
  `body.mass` (`mass` in kg, since 2026-12-30). See "Materials and mass" in `CHANGELOG.md` and
  [Materials of bodies](docs/plans/2026-11-18-extensions-mesh-assemblies.md#materials-of-bodies). Left:
  - Moments of inertia (`about` and `inertia_g_mm2` of `component.properties` and `occurrence.properties`): the kernel's
    WebAssembly build gives volume and centre alone. They could be worked out from the mesh. M.
  - Materials in STEP files, both ways (upstream writes and reads names and densities). M.
  - The Physical Material dialog lists the kinds of engineering data and their sources. To view the values, use
    `material.inspect`. To enter or change them, use `material.create` or `material.edit`. M.
  - Mass Override in the app: `component.physical_override` is a command only, as upstream's; a component's Properties
    shows it. Its one use upstream is a robot's file (URDF, SDF), which NuoCAD does not write. S.
  - Upstream's material libraries (`library.*`, and `entry` of `material.assign`) and PBR values: out of scope
    (decisions 58 and 60 of the plan).
  - `mass_g` of `inspect.parameter_sweep` and `inspect.parameter_variants` (upstream gives it for each candidate). S.
  - A bill of materials window: `assembly.bom` and its masses are for agents only; the app shows no bill of materials. M.
  - NuoCAD can check a card and calculate directional stiffness, but has no simulation solver. Choosing a tapping
    drill by material waits for step L2 (mating parts).
  - Paste New carries a body's material, but not a look given with `appearance.assign`, as before. S.
  - Make a pattern of two cubes, exclude both from the mass, then increase the count to three. NuoCAD counts the
    third cube because it replays the pattern before the exclusions. Upstream excludes the new cube
    (`inherit_new_copy_appearances`). S.
  - Paste New records `body.mass` after all the copied steps. Later history edits can change which pasted bodies
    count. Increasing a pasted pattern's count can add a copy that counts even if the original was excluded before
    the pattern. Undoing the step that included an external source body again can also exclude its pasted copy.
    Record each exclusion or inclusion immediately after the step that created the copied body. S.
- **Why:** later edits can change the total mass unexpectedly. The other items would extend how people use materials.
- **Priority:** P2 for inertia and STEP, P3 for the rest.

## P2 — Design properties: what the 2026-12-17 port left

- **What:** upstream's design properties landed (`document.metadata*`, File › Design Properties…, 3MF Title, Designer,
  Description and LicenseTerms; `CHANGELOG.md`). Component part properties (`component.metadata*`, L5), parameters (P1),
  STEP header export, STEP product data (part number, description and revision both ways), 3MF dates and `partnumber`,
  and `also_export` (STL, 3MF, STEP) all landed on 2026-12-20 (STEP header import remains unported). Still left, each
  refused today with its reason: `part_number_expression` and parameter-driven
  `bom_quantity` (tracked under "Parameters: what the 2026-12-20 port (step P1) left"), and `cache_level` (how hard a
  save compresses).

## P1 — Surfaces and thicken (the plan)

- **What:** `docs/plans/2026-12-07-surfaces.md`. Zero-thickness surface bodies, then `surface.thicken`, which makes a solid of one (owner, 2026-12-07). S1 (a body may be open; `surface.extrude` makes one) and S2 (`surface.thicken`, with join/cut/intersect through the kernel's `boolean`, which landed 2026-12-13) come first; S3 to S6 port the rest of `surface.*`, revolve, loft and sweep together with their `solid.*` twins.
- **Why:** Skins, fairings, wingtips and cowlings are surfaces first; thickening one gives the part.
- **Cons:** Every body command, the measures, export and the viewport learn that a body can be open.
- **Effort:** S1 and S2 CC M each; S3 to S6 CC L each. **Priority:** P1. **Depends on:** nothing for S1.
- **Done (2026-12-07):** S1 and S2 (`surface.extrude`, `surface.thicken`; its join, cut and intersect 2026-12-13,
  after the booleans landed). **Left of S1:** `model.faces` and `model.edges` landed on 2027-01-01 and take surface
  bodies as well as solids (only mesh bodies are refused); STEP
  export writes a surface body as a named surface model (2026-12-20). Fillet edges, sketches on a face and projections
  took roles of extrude, fillet and combine steps only until T1 (2026-12-20), which made a surface's and a thickened
  body's roles referenceable. One body per thicken; `bodies` with several waits
  for a decision on how the new bodies are named. Upstream's STL and 3MF write a surface's mesh, while NuoCAD's print
  tessellation refuses it: an open question for the owner once export is ported.
- **Open from the S1/S2 review (2026-12-08):** Thicken refuses a ring whose outline and hole grow into each other;
  joining them is not ported. A solid OCCT left with a sewing gap now measures as a surface (no volume), as
  upstream's does. Closed 2026-12-10: a thicken records the step that made its surface, so a rename keeps it; the
  timeline lists both surface commands, and a surface extrude leaves its sketch shown, as upstream's does. Left: a
  thicken's `bodies` keeps the name it was given, so after a rename its params show the old name (replay reads the
  recorded step; `foldedSteps` gives the current one in `bodyNames.bodies` since 2026-12-17); double-clicking a surface step in the timeline says the command is not ported, until the surface
  dialogs are.
- **Found at `0d753a90` (2026-12-13):** upstream sweeps a whole spline or ellipse into one wall (8521e0c81a, #27717);
  NuoCAD gives an ellipse four walls (`side:e1` to `side:e1#4`) and a spline one per span, so porting it renames those
  walls. A boolean's message for a surface operand names Thicken only, until Surface › Trim is ported (a join's names
  Stitch since T1).
- **Done (2026-12-20), slice T1 (the import tools; S3 to S6 were reordered into slices T1 to T5):** `surface.stitch`,
  `surface.unstitch`, `surface.reverse_normal`, `surface.offset` and `surface.patch`, faces and edges named
  `{step, role}`; the roles of every surface step are referenceable now (`NAMED_STEPS`). **Left:**
  - OCCT's filling fits a g1 patch on a square loop with a dip at the rim and a point fill with a sharp spot near
    its point, where upstream's fill_loop fits a fair grid; Thicken of such a fill is slow (half a minute) and its
    volume off. Porting fill_loop would fix both.
  - The surface tools have no dialogs yet (double-clicking one in the timeline says it is not ported).
- **Done (2026-12-20), slice T2:** `surface.trim` (plane, tool, curves, mutual with stitch), `surface.untrim` (holes,
  outer, in place) and `surface.extend` (natural, tangent, curvature, law; by distance, up to a plane, face, whole body or
  the bounds). **Left:**
  - Extend cuts the grown face where it meets its target, so a target already meeting the face is refused outside law
    mode; upstream cuts only the extension. A trimmed edge of a curved face extends in law mode only.
  - Up to a whole body smaller than the edge, the nearest face that passes the surface by stops the whole extension;
    upstream stops each part at the face it meets first.
  - `up_to: "each_other"`, `extend_target`, a mutual trim's `extend` and the curves' `face_normal` direction are refused
    as not ported (the last needs OCCT's normal projection, missing from NuoCAD's build).
  - A face reference reads a point its step recorded on the face; after a trim cut that point away it names no face
    (pick the face on the trim step instead). Binding a face to the piece a trim left would need face history.
- **Done (2026-12-20), slice T3:** `solid.revolve`, `surface.revolve`, `surface.sweep`, `solid.loft`, `surface.loft`;
  `solid.sweep` is the 3D sketches plan's (#82), kept over T3's own port on the rebase. **Left:**
  - On main's `solid.sweep`, what T3's port had: `scale` (an end scale, a linear law; refused by name) and `touching`.
    (A path that bends tighter than the profile reaches is refused since 2026-12-25, #39597.)
  - No dialogs yet for revolve, loft and the surface sweep and loft (main's Sweep dialog is `solid.sweep`'s).
  - Not ported, refused by name (`solid.sweep` has its twist since 2026-12-23): twist, rails and `rail_fit` (MakePipeShell's auxiliary-spine modes), a body's edges as
    a sweep path, path curves of several sketches, a body face as a profile or section, `tip: tangent`, centerline,
    connectors, `leave`, continuity above g0 and crown (a fitted loft), `sampled_ends`, angle and scale expressions,
    `new_component`, `keep_removed`.
  - A path whose line meets an arc at a corner is swept with OCCT's transformed transition (its mitre fails there);
    upstream mitres the corner.
  - Profiles swept or lofted apart become one body; upstream makes one per region.
  - A sweep along a path of several curves names its faces per profile curve, numbered by position (`side:c1#2`), not
    by the path curve each runs along.
  - Slow in OCCT, found building the demos: Thicken of a surface revolved from a 3-point arc takes about 20 s (from a
    line, under 0.1 s), and a sweep scaled along a path of a line, an arc and a line, joined to a lofted body, takes
    about 15 s to rebuild. The demos use a line and an unscaled handle; why the offset and the scale law are slow there
    is not looked into.
- **Done (2026-12-20), slice T4:** `surface.ruled`, `surface.blend`, `surface.boundary` (loop and network),
  `surface.fillet`, `surface.chamfer`. **Left:**
  - Not ported, refused by name: ruled round corners and far handles, a mitre between a curved strip and one ruled
    another way; blend `bulge`, `align`, g3, closed chains, a stitch onto a solid; a boundary crown on three or four
    curves, a network's body edges (continuity, strength) and `join`; a surface fillet's or chamfer's `extend`;
    expressions for every length and angle.
  - A blend is OCCT's filling with Hermite points across the gap, not upstream's exact bridge: its shape between the
    chains differs from upstream's where the faces beside them curve.
  - Ruled ring and cone strips come out as B-splines of the exact shape; upstream makes planes and cones.
  - `surface.fillet` and `surface.chamfer` with `trim: none` make one body holding every round; upstream makes one per
    seam.
  - No dialogs yet for the T4 commands.
- **Done (2026-12-20), slice T5 (surface quality), in part:** `surface.fair` and `surface.match`. **Left:**
  - g2 and g3 against a face: this OCCT build's filling throws on G2 (its order is read as 3), so `surface.match`
    takes g1 only (upstream's default is g2), and g2 sides beside a face are refused in `surface.blend`,
    `surface.patch` and a crowned `surface.boundary`. A newer OCCT build, or a G2 constraint of NuoCAD's own, would
    lift it.
  - `surface.fair` refuses periodic B-spline faces, and leaves a trimmed face's edges where they were (OCCT's edge
    tolerance widened) where upstream rebuilds them on the moved surface.
  - `surface.match` keeps its far side to OCCT's filling tolerance (micrometres), not round-off, and runs the filling
    25 times (about 1.5 s).
  - Not ported: `surface.morph` (needs a B-rep modifier this OCCT build lacks), `surface.offset_curve` (needs 3D curves
    in sketches), `surface.midsurface` and `surface.midsurface_analyze` (a slice of their own). Reasons in the plan,
    "What T5 found".
  - A solid lofted through three circles takes about 5 s to build and measure; not looked into.
  - No dialogs yet for fair and match.
  - The timeline shows a law extension with the plain extend icon: upstream's `extend_law` drawing is under its brand
    licence and not vendored, so it waits for a drawing of NuoCAD's own.
- **Found in the ship review of slices T1 to T5 (2026-12-20), not fixed:** none of these fails a test or builds a
  wrong shape that reports ok; each is worth a look when its command is next touched.
  - Trim, boundary and loft curves don't follow a split of the sketch curve they name; a split leaves the step on the
    old curve id.
  - Untested state-matrix cells: retract and rebind of a reference to a surface tool's role and to a revolve's role.
  - Loft walls are named `face:<k>` when the first section is a point, a circle or a mismatched chain, and an arch
    gets two start caps of the same role; a sweep of open and closed curves together names the closed one's seam
    `side:c1|rim`.
  - A revolve amend accepts references to later steps; a patch amend doesn't convert continuity entries named by
    index; replay doesn't check an extend's `mode`; `surface.boundary` ignores `samples`.
  - Mesh bodies reach the new surface operations through direct casts rather than `brep()`, so a mesh operand fails
    with OCCT's error, not a refusal by name.
  - `measure().closed` now reads a sewn shell's closure, not only a solid's; callers that read it as "is a solid"
    should be checked.
  - `surface.match`: a far side that should leave along a tangent may leave the wrong way round (not reproduced);
    match and fair run on the main thread and can stall the app for a second or more.
  - `revolveSpan` with `angle2` is untested against upstream's numbers, and the revolve roles are not in the
    references docs.
  - Tests: the icons test passes when an ICON entry is missing and reads icon folders by paths relative to the
    working directory; the match tangent check assumes evenly spaced samples; a Value comment in
    `tests/surface-shape.test.ts` sits above the wrong test; the groove test is slow; no session amends a surface
    fillet's `trim`; `component.move_features` clash guards are untested.

## P1 — Clearance, interference and requirements checked on replay (the plan)

- **What:** `docs/plans/2026-12-16-clearance-requirements.md`. Port `inspect.clearance` and `inspect.interference`
  (R1, R2), add a directional gap (`inspect.gap`, R1b), then `requirement` log entries with a typed clearance or
  no-overlap check (contacts became upstream's intended contacts), evaluated on every replay with a status (pass,
  fail, conflict, unknown, inert; `suspect` is not built yet)
  (R3), a guard against weakening a limit without a reason (R4), notices and an export warning the user confirms (R5),
  and the UI (R6).
- **Why:** design.md's binding diff is blind to cross-step interference and leaves it to assertions; this makes those
  assertions real, bound to steps and face roles, so a parameter edit that closes a gap fails loudly.
- **Cons:** A new log entry kind; evaluation adds kernel distance queries to replay (memoised per operand).
- **Effort:** R1 to R5 CC M each, R6 CC L. **Priority:** P1. **Depends on:** nothing for R1; components and
  occurrences for the occurrence extension.
- **Done (2026-12-18):** R0 (the plan, design.md), R1 (`inspect.clearance`), R1b (`inspect.gap`), R2 (`inspect.interference`), R3 (the `requirement` entry, its evaluation, `requirement.*`), R4 (the weakening guard; `assembly.intended_contact.*`), R5 (notices, `changed`, `warnings`, the `get_state` summary, the export warning with `proceed`), R6 (the Interference dialog with Make requirement, the Requirements folder, the overlay, the not-met count).

## P2 — The clearance calculations as MCP tools of their own (owner, 2026-12-18)

- **What:** Offer the clearance calculations this branch built as MCP tools an agent finds without looking them up:
  `inspect.clearance` (overlaps, near pairs, each body's nearest), `inspect.gap` (the shortest gap between two bodies
  or faces, or the travel along a direction before they touch) and `inspect.interference` (shared volumes and their
  intent), each with its own name, description and params schema in the tool list.
- **Why:** The owner wants them available as MCP tools. Today an agent reaches them only through the generic tools:
  `list_commands` or `describe_command` to find them, then `read` with the command's id (tests/mcp.test.ts).
- **Cons:** It goes against the decision of 2026-11-21 ("a few generic MCP tools instead of one per command", the
  agent-interface entry above), and every tool in the list costs tokens on every call (`docs/cad-api.md`'s budget).
  Ways to square it: a short list of promoted tools beside the generic ones, chosen by the exposure-policy eval
  ("Exposure-policy eval: typed tools vs execute+catalogue" below), or a better `list_commands` summary for them.
- **Context:** The calculations are `src/ops/clearance.ts` (measurePair, measureGap, directionalGap) over the kernel's
  `distance`; the MCP tools are `src/mcp/tools.ts`. Requirements use the same calculations on every replay.
- **Effort:** CC S for the tools themselves, once the exposure question is settled. **Priority:** P2. **Depends on:**
  the owner's choice between promoted tools and the generic `read`.

## P2 — 3D sketches (the plan)

- **What:** `docs/plans/2026-12-18-3d-sketches.md`. 3D sketch curves (upstream's wires: 3D points, lines, arcs and
  splines on the ordinary sketch, with a 3D Sketch flag) and the 3D half of sketch Move/Copy: the Z arrow, the X/Y/Z
  rings and `sketch.move` `spatial` and `z` (owner, 2026-12-18). Steps W1 (wires exist) and W2 (the 3D moves) answer
  the request; W3 to W9 add 3D drawing by hand, the 3D solver, 3D constraints with planes and model edges, modify
  tools, Include 3D Geometry, 3D DXF import and sweeps and pipes along 3D curves; step P ports Pierce.
- **Why:** The b01cd951 port left the 3D manipulator out because NuoCAD sketches are planar; upstream's sweeps, pipes
  and lofts take 3D sketch curves as paths and rails.
- **Cons:** A second solver (upstream's wire LM, ported) runs after the 2D solver in every sketch with 3D curves.
- **Effort:** W1, W2 CC M each; W3, W4, W6 CC L; W5, W7, W8 CC M; P CC S–M. **Priority:** P2. **Depends on:** nothing;
  the owner answered the plan's questions on 2026-12-20 (as upstream: sweep and pipe right after W2, 3D curves stay put
  when the plane moves, Pierce ported).
- **Done 2026-12-20:** W1, W2, and `solid.pipe` and `solid.sweep` along planar and 3D curves (W9's first part: the
  kernel's `SpacePath` and `sweepPath`, upstream's `path_points` resolver).
- **Open from the pipe and the sweep:** the dialogs (done 2026-12-20, with the `pipes-and-sweeps` demo) leave out what the
  commands leave out, and the Sweep's Direction pick (Follow Direction shows only as an edited step holds it; an agent
  sends any direction), upstream's automatic switching between New Body and Join while the dialog is open, Tangent
  Chain, and double-clicking a curve to pick its whole chain. A path of model edges
  (`path_body`, `path_edges`), `keep_removed`, `new_component` and `participants`. The sweep's body face profile
  (`face`), `scale`, guide rails and `whole_curves`. Toward a direction that is not square to the plane of its path, a
  section drawn slanted to a path of more than two pieces with corners is refused: OCCT's RightCorner mitres leave an
  invalid solid there, and upstream assembles its own mitres (as NuoCAD does since 2026-12-25 where the section turns
  with the path). The fixed `direction` orientation is OCCT's binormal mode, which differs from upstream's only for a
  path that runs partly along the direction.
- **Done 2026-12-23: `twist` on `solid.sweep`** (now `kernel/geom/src/twist.rs`), with the dialog's Twist field. **Left:**
  - A twist along a path with corners is refused (but for `orientation: "parallel"`); upstream mitres the twisted walls at
    the corner. It needs each wall carried on to the mitre plane and cut there. A round profile about the path, which no
    twist changes, is refused there as well.
  - With a direction as `orientation`, a twisted sweep follows upstream (the section stays square to the path), and the
    untwisted one OCCT's binormal mode (above). Along a path that runs partly along the direction, putting on even a tiny
    twist therefore changes the shape: a section swept along one Bézier curve measured 1677 mm³ without and 2100 with it.
    Building the untwisted sweep with the twist's walls would settle both.
  - Two bodies twisted about one axis by the same angle, in the same or in opposite hands (a knurl): OCCT returns a wrong
    solid without an error, at every fuzzy value tried. It is found (`kernel/geom/src/boolean_check.rs`) and refused; one body
    about 1% larger, or 0.05 mm to the side, works. The same goes for a bar and the same bar twisted by less than about
    half a degree. The check asks the kernel's own point search wherever
    the triangles of the result and its operands disagree, and usually takes under two seconds. A result it lets pass is
    off by less than about 0.1% of a body, or only by slivers thinner than 0.003 mm; of a body some thousand times as long as
    thick, few lines meet a short stretch, and a loss of a few percent can pass. Such slivers are 2% of a strip 0.02 mm
    thick. A body thinner than about 0.006 mm is refused for that reason.
    The same profile twisted in opposite hands by more than 270 deg together is refused before the boolean, which hung
    for minutes in 5 of 33 such pairs (`wound_against` in `kernel/ops/src/screws.rs`; along a straight path only, by what is
    left of the walls, added up over the pieces of a path). That was the kernel NuoCAD had up to version 0.21.0; in the kernel
    module none hung without the refusal: of 33 cases (11 pairs of
    twists, each joined, cut and intersected) 6 were built and 27 refused, as a part of a body was lost or the result was no
    valid solid, after up to a minute, and a deadline stops them (`docs/kernel-km2-sweeps.md`, 2026-12-29). The refusal stays (owner, 2026-12-29).
  - Round a closed path the profile has to come back side for side, as upstream's `closing_offset` has it: a square with one
    side drawn in two pieces is refused at a quarter turn.
  - A sweep whose section does not turn with a path that has corners gets a wrong volume and no warning where the path
    comes back: kept parallel along lines up from (0, 0, 0) to (20, 0, 20) and (0, 0, 30) and down to (20, 0, −5), a 4 mm
    square has −80 mm³. One that turns with its path is joined where it crosses itself since 2026-12-25, and refused where
    a stretch without corners does (`runsIntoItself`, #34650).
  - A path that starts in the profile's plane and comes back through it at the profile: the twisted sweep takes the
    profile for the section at the start, beside the path, as upstream's `at_path_start` does; the untwisted one takes it
    where the path meets it.
- **The volume of a helical wall cut along its length is off by up to 1e-4** (found 2026-12-30): on the YZ plane, sweep a disc of radius 2 mm with its centre at (2, 0) and a twist
  of 200 degrees along the fit spline through (0, 0), (20, 0.5), (35, 12), (55, 14) and (70, 0) on XY, and cut from it a
  box with corner (-50, -60, -40), length 150, width 120 and height 40.4. `inspect.measure` gives 680.125 mm³ instead of
  680.052; Split Body of the same sweep at that height gives 680.052 mm³ and is not refused. The wall is closed round
  its section, and a face that is left across the line where it closes runs past the wall's last knot, where OCCT's
  adaptive integration (`volume_of` in `kernel/ops/src/measure.rs`) no longer splits at the knots. Gauss–Kronrod is
  right there and takes 0.1 to 1.5 s a body. Plain sweeps, pipes and cylinders of STEP files are right across that line.
  The surface area of a body with helical walls is off by up to 3e-5 besides, since its flat and round faces are
  integrated by fixed order; adaptively they are right, as beside other rational walls, but recorded sessions move.
- **Shell checks a shell's fixed-order volume against its triangles to 1e-4** (found by reading 2026-12-30,
  not reproduced; `checked` in `kernel/ops/src/shell/check.rs`): it could
  therefore refuse a right shell of a sweep trimmed round a tight bend, where fixed-order integration is off. Half tubes
  of radius 4.5 and 4.99 mm with eight wall thicknesses were tried and are refused both before and after this change.
- **Open from the final review (2026-12-20):** a sweep of several profiles joins their swept bodies and leaves each in
  the kernel's memory (`replay.ts` sweep `tool`, as the engrave tool's pieces are left): the `Kernel` interface has no
  way to free a body, so freeing them needs one, S–M. A world-form `sketch.move` (`spatial`) in a placed component is
  converted into the component's coordinates on every replay (`sketchops.ts` `inComponent`), so moving the component
  afterwards changes where the move lands: record the motion in component coordinates, or confirm upstream's
  `inverse_owner_frame` reads it the same way. The closed-path split (`fromProfileOnClosedPath`) is skipped when every
  path entry is `{sketch, curve}` of one other sketch, because `path_sketch` still counts as a used sketch. A Move/Copy
  dialog event recorded by v0.1.0 lacks the 3D fields and `parseTrack` skips it (a fix with its test is drafted:
  default the 3D fields when they are absent).
- **Agent parity, pictures:** the view tools' sketch labels (`sketchCandidates` in `src/view/labels.ts`) tag planar
  curves and points only, so a picture puts no `w`/`q` tag on a 3D wire or point; an agent reads their ids through
  `sketch.inspect` (`wires`) and reaches every 3D command through `execute`. Labels for wires need `SketchView` to
  carry them and the highlight and selection refs to name them.

## P1 — Feature demos (the construction-replay plan's next part)

- **What:** "Feature demos" in `docs/plans/2026-11-18-construction-replay.md` (steps D1 to D5). One scripted demo per feature group in `demos/` (sketch drawing, constraints, sketch modify, offset and patterns, curves, reference geometry, solid features, booleans, history), recorded from a calls file with a caption per step and a generated session track (pointer, tool, dialog card); Help › Demos… plays one over the construction replay with the viewport free to orbit; **Take over**, at the end or mid-replay, opens it as an unsaved design whose undo walks back through the demo. Every demo also runs through the recorded-session checks of `tests/sessions.test.ts`.
- **Why:** A person learns each feature group by watching it and then trying it on the result (owner, 2026-12-13); the demos double as regression tests.
- **Cons:** Nine demos to script, caption and keep current; a new command's demo is one more thing a port unit lands with.
- **Context:** The replay's paces, view-only lock, voice notes and session track are built (same plan, 2026-11-18); no recording has a track yet, and nothing hands a watched design over.
- **Done 2026-12-13, D1 (the demo corpus):** `demos/` with its README and the first demo, `sketch-basics`; a calls file with a `title` is a demo (group, order, a `say` per call, no refused call), checked by `tests/sessions.test.ts`.
- **Done 2026-12-13, D2 (the generated track):** `record` writes `sessions/demo.jsonl` from the calls (captions, tools, dialog cards, clicks; `src/runtime/demo-track.ts`), and the replay overlay and the video export show each step's caption. 
- **Done 2026-12-14, D3 (the gallery):** Help › Demos… and the empty design's link list the bundled demos by group and play the one picked at the demo pace (a step every 1.5 s), the person's pace put back after; app only (`src/ui/demoCatalog.ts` from `main.tsx`), the library build has none. Next: D4 (Take over).
- **Done 2026-12-14, D5 (the other demos, owner: "a handful", several groups to a demo):** six demos in all (sketch basics, shapes and curves, constraints and dimensions, sketch editing, solid modeling, sketching on a part), together showing every command a log could hold then (the plan-scans commands merged from `main` later got theirs on 2026-12-29, below), which the demo coverage gate in `tests/sessions.test.ts` keeps; each is replayed as fast as possible and its final picture compared with the stored one. Still open: the `AGENTS.md` rule that a new command lands with a demo (waits for the owner).
- **Done 2026-12-14, D4 (Take over, owner: a prominent demo notice and Stop button):** a banner over the viewport while a demo plays, with Stop (Space); stopped, Resume or Continue from here myself, which opens the design shown as an unsaved `<title> (from demo)` whose undo walks back through the demo's steps; at the end Take over and Watch again. Left: keeping the rest of the demo as redo after Take over (the plan's "Not in this plan").
- **Done 2026-12-29, nine more demos:** `embossing-and-engraving`, `tracing-a-picture`, `parameters`, `imported-parts`, `fits-and-clearances` and `placing-parts` show the commands that had none (SVG and DXF import, canvases and decals, emboss and engrave, parameters, STEP and mesh import, Convert Mesh, Remove, requirements, intended contacts, Paste New, moving, grounding and nesting placed parts); `holes`, `extrude-extents` and `combining-bodies` show the settings of Hole, Extrude and Combine that no demo used. With dialog cards for Hole, Emboss, Engrave, Insert SVG/DXF, Interference and the canvas dialogs.
- **Open, after those nine:**
  - `DEMO_UNCOVERED` in `tests/sessions.test.ts` still lists `appearance.paste` (it needs the `appearance.copy` read, which a demo cannot hold).
  - Insert Mesh, the Move dialog for placed parts and the Parameters window have no dialog card in a demo, so those steps show their caption only (Insert STEP and Convert Mesh open no dialog; `requirement.no_overlap` and `requirement.rationale` have no card either). In a recording made by hand, `dialogShapeOk` in `src/ui/track.ts` also drops the Insert Mesh, Save Mesh and moved-occurrence dialogs, as it has no case for them (Emboss and Engrave were dropped too until 2026-12-29).
  - Settings no demo uses yet: Sweep's Twist and Orientation, Revolve To, Loft with Join or Cut, Engrave's flat end. The coverage gate counts commands, not settings.
  - The Interference dialog makes a clearance requirement with a smallest gap only; one with a largest gap (`max_mm`) takes an agent.
  - A placed decal is covered while the face it lies on is lit (the pointer on it, or the face selected), as the lit face is drawn over everything on it (`FaceHighlight` in `src/ui/viewport/scene.tsx`). To see it: `placing-parts`, taken over, with the pointer on the tray's front.
- **Effort:** CC L in all (D1 to D4 CC S to M each, D5 CC L). **Priority:** P1. **Depends on:** nothing.

## P2 — Faults found while scripting the demos (2026-12-14)

- **What:** behaviours the demo scripts had to work around (seven; the sixth is fixed), each to reproduce in a session and then fix or confirm against upstream:
  1. **Concentric with a fixed arc centre distorts the sketch:** `sketch.constraint.concentric` with `{a: <circle>, b: <arc>}` while the arc's centre is fixed threw the outline far out of shape (a notch about 150 mm off); `{a: <arc>, b: <circle>}` works. The operand order should not matter.
  2. **Move/Copy of a rounded rectangle's curves leaves its centre point behind:** `sketch.move` given only the curves of a `sketch.rectangle.rounded` distorts it (40 × 24 moved by (155, 50) came out about 23 × 8, misplaced), as the centre point tied to its construction diagonal stays; moving its points works. Move should take the centre along, or refuse.
  3. **A face sketch is refused after a Combine Join through that face:** a 40 × 40 box joined with a cylinder centred on its top (radius 12, through the top), then `sketch.create` on `{face: {step: <box>, role: "top"}}` is refused with `UnresolvedReference`; with the cylinder at the box's edge it works (`booleans.calls.json`). The top face with a hole in it should keep its role.
  4. **Tangent Arc's `created.points` order follows the arc's direction:** for a clockwise tangent arc `created.points.0` is its end, for an anticlockwise one `created.points.1`; a script closing an outline on `.1` closed it at the arc's centre without a word. Compare with upstream (`sketch.arc.center_point` stores clockwise arcs reversed on purpose).
  5. **AutoConstrain adds constraints already implied** (a vertical on a polygon side that Polygon and Perpendicular fix, a length on a side Equal ties), leaving the solve at a borderline rank: the constraints demo recorded differently under Bun and Node until it was rewritten. The solver's freedom count takes such an implied constraint (a length on a Polygon side whose size is fixed, a second length under an Equal) as removing a freedom. Arcs add to it: their radius and angles go through `Math.hypot`/`Math.atan2` on every solve, which Bun and Node may round differently in the last digit, so a sketch whose arcs move while solving can record differently under the two.
  6. ~~Edit Sketch after a Combine and a Fillet silently drops later features~~ (fixed 2026-12-27: the fillet was built before the steps between it and the extrude whose edge it names; the session is `reopened-sketch`). The other five have other causes.
  7. **Deepening an engraving breaks a sketch placed on the same face after it:** on a plate, engrave lettering with a V bit, place a sketch on the plate's top face, engrave a border from it, then Edit Feature the lettering deeper: the border's sketch goes into conflict and its engrave is skipped, as the letters now cut the face up differently. `embossing-and-engraving` engraves the border first (found 2026-12-29).
- **Why:** each turns a reasonable script or UI action into a distorted or refused design.
- **Context:** found by the agents that wrote `demos/` (2026-12-14) and the nine of 2026-12-29; 1 to 5 and 7 are open. Write the session first (tests/sessions/README.md, "A bug that a sequence of steps shows").
- **Effort:** CC S to M each. **Priority:** P2. **Depends on:** nothing.

## P3 — Sketch offsets: what the port of solidcraft #43338 and #41863 left (2026-12-30)

- A new offset of a rounded outline whose corner arcs are slightly inexact is still refused (the rest of upstream #38002).
- An offset made with a fillet copied refuses a larger distance that would use the fillet up: it has to be made again.
- Upstream's `offset_sliding_ends` is not ported.
- The arcs an offset left out are not told to the sketch solver, which doesn't use them: a field in its request would need
  a new kernel module.

## P3 — Fillet and chamfer edges cut in pieces: what the port of solidcraft #37729 left (2026-12-30)

- The face a fillet makes is named after its edge's name now, so a sketch on that face asks for it again when the edge's
  number changes.
- An edge that was whole when it was picked, was cut in pieces since and then moves (a thicker plate) is asked for again:
  the picked point is on none of the pieces. Upstream does the same.
- A fillet's dialog that is left open while its last edge change is undone still lists the edges of before the undo, and OK
  then changes the size alone: the edges are sent only when they were picked anew in the dialog. The preview shows what OK
  does. To see it: change a fillet's edges, open its dialog, undo with the dialog open, press OK.

## P2 — A cut in a mirrored body fails once its part gets another step (2026-12-27)

- **What:** in a component make a 20 mm cube named `Block`, mirror the component as the opposite hand, cut a 5 × 5 mm hole
  through `Block (mirror)` from the root, then add any step to the part, such as a 3 mm box beside the cube or a sketch.
  The cut fails: “the body step … made is not in the design”. Deleting the added step brings the cut back.
- **Why:** a mirrored part cannot be worked on from outside and then changed. The failure is shown, on `main` too.
- **Context:** the mirrored body waits for the part's last step, and `solid.box` with `operation: "cut"` does not wait for
  the mirrored body it names (`producersOf`, `src/ops/replay.ts`). Waiting for it is not enough: a join in the part waits
  for every body step before it, the cut in the mirror among them, which would close a circle, and the mirror would then
  be built without the join and without a word.
- **Effort:** CC M. **Priority:** P2. **Depends on:** nothing.

## P3 — A sketch nothing uses can bring a cut into a mirrored part (2026-12-27)

- **What:** a part mirrored for the other hand is built after the last step of the part it mirrors, and has the cuts and
  moves made to that part's bodies from outside it up to there. Any later step of the part moves that place, also one
  that changes no body. To see it: in a component make a 20 mm cube named `Block`, mirror the component as the opposite
  hand, and cut a 5 × 5 mm hole through `Block` from the root: the mirror stays whole (8000 mm³). Add a sketch to the
  part and use it for nothing: the mirror now has the hole (7500 mm³).
- **Why:** which cuts the other hand has should not depend on a sketch nothing uses. Opening a sketch again no longer
  moves the place (fixed 2026-12-27, session `mirrored-part-other-sketch`).
- **Context:** `producersOf`, case `component.mirror.body`, and `placeOf` in `src/ops/replay.ts`. Counting only the steps
  that change bodies would take such cuts out of the mirror in saved designs (2 of 128 random designs), so the owner
  decides first whether a cut from outside belongs in the other hand at all.
- **Effort:** CC S. **Priority:** P3. **Depends on:** that decision.

## P2 — Other places that tell faces apart by their centre alone (2026-12-24)

- **What:** a face picked in a view is named by its number since 2026-12-24 (`faceRefs`, `src/runtime/runtime.ts`), as a
  pipe's bore and its outer wall, or a round groove's island and the ring round it, have one centre. The extent To a
  point (`src/ops/replay.ts`, the `To` pick's `partTopology(…).faces.find`) still takes the first face with the centre
  of the one hit, and an edge is named by its midpoint alone (`edgeRefs`, `src/runtime/runtime.ts`).
- **Why:** an extrude to a point on the island may go to the ring, or a pick on one of two edges with one midpoint may
  name the other, without a word.
- **Context:** the drawn faces and the topology's have the same numbers on every body of the 141 designs in
  `tests/sessions` and `tests/bench/sessions` (2,282 faces); the edges are sorted by name, so theirs differ. Write the
  session first.
- **Effort:** CC S. **Priority:** P2. **Depends on:** nothing.

## P2 — The scope by category (owner, 2026-12-04): what came into scope

- **What:** The ledger's scope is one rule per upstream namespace (porting guide §1); it grew from 189 to 469 ids and from 35 to 50 `FeatureKind` variants at `54dafd85`. The 280 new rows are `not_started`. What the owner named: every sketch primitive and construction line (`sketch.construction_line.*`, `sketch.centerline`, the tangent circles, conics, spline editing, 3D sketches), sketch file import (`sketch.insert_dxf`, `sketch.insert_svg`, `sketch.insert_airfoil`), selection (`select.*`, `selection.*`), the workflow commands (`edit.repeat`, `view.fit`, `view.home`, timeline folders, copy and paste), every solid primitive, operation and alignment (`solid.cone`, `solid.emboss`, `solid.align`, `solid.dome` and the rest), components and occurrences, physical materials (`material.*`, ported 2026-12-27), and part metadata (`document.metadata*`, `component.metadata*`). With them, by the same rule: `browser.*` (visibility, isolate, groups), `mesh.*` (the extensions plan's M4), `file.save_as`, `doc.recover` and the rest of `inspect.*`.
- **Surfaces** came in on 2026-12-07 (owner): `surface.*` (24 ids, 23 variants); scope 493 ids, 73 variants. The work is its own entry, "Surfaces and thicken".
- **Open:** Tabs (`tab.*`, `view.next_tab`, `document.list`, `.activate`, `.close`): out until the several-open-designs question is decided. `joint.*`: create, rigid_group, delete, list and solve came in on 2027-01-01 (docs/plans/2027-01-01-agent-command-interfaces.md), the rest is out, as is `assembly.*` but its parts list and intended contacts, until a step of the extensions plan needs them. `frame.*` (tube frames) stays out unless the owner wants it for tube fuselages.
- **Not done with the change:** ~~the UI's toolbar list (`src/ui/generated/commands.json`) still holds the old scope~~ (regenerated at `54dafd85` with stage 1 of the shell redesign, 2026-12-07: the 493 in-scope ids, the new ones disabled with "not ported"). The 15 new `FeatureKind` rows in the guide's §9 say "not mapped yet" for their kernel calls. `sketch.draw.dimensioned`, which NuoCAD had as its own command, is upstream's: its row is `ported`, without `as_drawn?`, `locate?`, a dimension given as `name = expression` and the reply's `created`, `defined` and `located` lists.
- **Why:** The list drawn at the first pin left out basic tools that existed then (tangent circles, centerline, save as, recovery) and every one upstream added since (cone, construction lines, airfoil import, selection by rule, repeat, fit), without anyone deciding.
- **Effort:** per unit, as always; the order is the guide's roadmap. **Priority:** P2. **Depends on:** nothing.

## P2 — The MCP support as a library (the plan): what is left

- **Built 2026-11-23 (#41),** ahead of stage 2 of the agent-interface plan (the plan's "Built so far"): the runtime side, `nuocad/mcp`, `nuocad/mcp/server`, `nuocad-mcp` with the file tool, `batch`,
  `get_history`, `get_operation`, the external tool, and the parts of E2 and E3 the plan names (registration,
  extension steps, reads and external commands, `defineCommand` in `nuocad/sdk`). Left: from E2 and E3, `requires`,
  `release`, opening without the extension and the builder worker; the "What an embedding app needs" section's three
  open points. ~~Known gap: the app does not notice when another client opens a different file~~ (fixed in `src/ui/store.ts`
  `leaveDocument`, 2026-12-24; only `nodeFileHandlers`'s `file.save` in a shared runtime remains, see "Basic solids: what is left").
- **What:** `docs/plans/2026-11-22-mcp-library.md`: stage 4 (the MCP adapter) of `docs/plans/2026-11-21-agent-interface.md` built as parts a host picks from, changes and extends: `nuocad/mcp` (the tools as values, the context they run in, the renderer, wrappers; no MCP SDK), `nuocad/mcp/server` (an MCP server and transports over a tool list) and the `nuocad-mcp` command as their default assembly.
- **Why:** The owner wants the MCP functionality usable as a library (2026-11-22): Wingwright Studio and other hosts serve NuoCAD's tools beside their own, limit them to some commands, and agent harnesses without MCP call the same tools.
- **Pros:** One tool list for NuoCAD's server, a host's server and harnesses without MCP; commands registered by extensions reach agents without new tools.
- **Cons:** A public tools API to keep stable from stage 4 on; an optional peer dependency on the MCP SDK.
- **Context:** Decided by the owner 2026-11-22 (the plan's "Decisions"): the official MCP SDK as an optional peer dependency of `nuocad/mcp/server` only, the tool value as the neutral shape for every harness, and no replacing a default tool's handler (wrap it, or exclude it and define one's own). Its section "What an embedding app needs" (from Wingwright Studio's requirements) is proposed for the owner's review (2026-11-22): a host's name, resources and prompts in `createServer`, handlers for an extension's external commands, commands listed through the runtime protocol across processes, and three open points (entity kinds of an extension, where an extension's read runs, external commands without a handler). Built before stage 2 (every command in the registry): the tools reach the runtime through its protocol only, so stage 2 enriches them without changing them.
- **Effort:** about +2 days human / +2 h CC on stage 4, and about +3 days human / +3 h CC more for what an embedding app needs. **Priority:** P2. **Depends on:** nothing for the known gap; the rest of E2 and E3 for `requires`, `release` and the builder worker.

## P2 — Sketch: what the 2026-11-22 round left

- **What:** One item is left (the rest were fixed 2026-11-23: Completed, "Sketch: what the 2026-11-22 round left, but
  the UI half"). **Sketch axes and model edges as operands, the UI half:** the core takes `x` / `y`, `{edge}`, `{vertex}`,
  `{axis}` and `{midpoint: {edge}}`, and the browser's origin axes feed Coincident, Collinear, Tangent and Symmetry.
  The constraint tools pick model edges and corners in the 3D view, with their hover, since 2026-12-22.
  Not yet: Dimension picking them, or an axis; Curvature and Horizontal/Vertical, whose commands take no model geometry;
  a drawing tool's point snapping to a body's corner or an edge's middle (upstream's `vertex:` snap and `snap_wake`; a
  projected edge's `mid:` snap works); an edge or corner in a further placement of its component, which is refused (a
  constraint's operand takes no `path`; Project takes one); a selected axis and curve applying when the tool starts (#15461);
  Mirror about `{axis}`; the first dimension scaling a sketch that holds an axis line (upstream exempts them); an
  amend sending a pick by index (recorded by role only when the step lands); the value a dimension measures in its
  reply; the operand types in `spec/cad-api.ts`.
- **Why:** Found while fixing its neighbours in the 2026-11-22 round, outside that fix; the core half landed then.
- **Effort:** human M / CC M (the 3D-view picking). **Priority:** P2. **Depends on:** nothing.

## P2 — The agent interface (MCP), derived from one command registry (the plan)

- **What:** `docs/plans/2026-11-21-agent-interface.md`: one definition per command in `src/ops/commands/`, from which
  validation, types, dispatch, the catalogue overlay and the MCP tools are derived, in six stages. Stage 1 is built
  (#29, 2026-11-21): the schema builder and the registry seeded with four reads (`sketch.inspect` and `sketch.solve` are #23's, with
  stage 1's fields on top: which coordinates are still free, the loose ends, profile material and picks), a change report (`changed`, `notices`) on every
  mutation result, and refusals that explain. Stages 2 to 6 (every command in the registry with dry run and
  postconditions, sight and diagnosis for solids, the MCP adapter with an eval, agent-shaped authoring, vision) are
  outlined and each gets its own spec; stage 4's adapter was built ahead of stage 2 as a library (#41, "The MCP
  support as a library"). The MCP adapter includes the voice notes recorded for construction steps: which
  step each follows, a transcript stored in the project, and the audio on request (the plan's "Voice notes").
- **Why:** An agent can change a sketch today and cannot read it, and an edit that wrecks the shape answers `ok` (the
  plan's "What the probes found"). A command is declared by hand in ten places; an MCP layer would be an eleventh.
- **Pros:** Stages 1 to 3 need no MCP server and serve tests and the UI; a feature added later gets its agent surface by
  being defined.
- **Cons:** Stage 2 moves all 50 implemented commands, in the files the sketch work edits in parallel.
- **Context:** Decided 2026-11-21: definitions in source, the schema builder NuoCAD's own code, and a few generic MCP
  tools instead of one per command (this replaces gate decision d1a of `docs/cad-api.md` §6). The plan's "Open decisions"
  lists five the owner has not taken, first when the MCP adapter is built relative to the hand-testable app, last who
  transcribes a voice note (recommended: a speech model run locally).
- **Effort:** Stage 1 human ~6 days / CC ~4 h; per stage in the plan's table. **Priority:** P2. **Depends on:** nothing
  for stages 1 and 3.

## P2 — NuoCAD as a plugin for Claude Code, Codex and Antigravity (the plan)

- **What:** `docs/plans/2026-12-20-agent-plugin.md`. G1 is built (2026-12-20): `plugins/nuocad/` with manifests for
  Claude Code, Codex and Antigravity, the repository as their marketplace, a launcher that starts `nuocad-mcp`
  (`NUOCAD_MCP`, else the runtime its lockfile pins, installed on the first start) in the project folder (`NUOCAD_WORKSPACE`, else the harness's),
  and the skills `design-part` and `verify-design`, whose worked examples `tests/agent-plugin.test.ts` runs through
  the launcher. G2 (the `v0.1.0` tag) is done. The plugin installs `v0.12.0` since 2026-12-26;
  `v0.10.0` (2026-12-24) had brought exports written to disk, STEP, and the open tab (agent views V10). Left: G3 (MCP roots as the file root), G4 (the skills'
  use of the user's own view), G5 (a hand-off skill), G6 (the eval; every listing beyond NuoCAD's own marketplace made
  ready, none submitted), G7 (knowledge skills).
- **Why:** Coding agents find tools as plugins; the CAD plugins in `openai/community-plugins` (Fusion, NX, Physical
  Engineering) show the shape, and NuoCAD's requirements checked on replay are what they keep beside the design.
- **Context:** Decided by the owner 2026-12-20: the server reaches users through a first release tag (`v0.1.0`), and
  AI workflows may come before the hand-testable app, so G3 to G6 need not wait; and every listing is prepared but
  NuoCAD is not listed for now (the plan's decision 3). Preparing means: a lockfile for what the launcher installs
  (Anthropic's directory needs a licence of any kind, exact pins and a lockfile), a skills-only variant (OpenAI's
  directory lists local servers as skills only), and for `openai/community-plugins`, which takes contributions under
  OpenAI's CLA and Apache-2.0, a test suite and the plugin folder's licence, still the owner's choice. Prepared
  2026-12-20 (`listings/README.md`): the lockfile install, the community-plugins suite and rehearsal script, the
  OpenAI desktop ZIP. Left for the owner per listing: the plugin folder's licence and the CLA (community-plugins),
  allowlisting and a verified identity (OpenAI), the portal's Validate and submit (Anthropic).
- **The listing step (for later; nothing is submitted until the owner asks per listing):** the plugin is ready for it
  since 2026-12-20: the final review's launcher findings are fixed (`~/NuoCAD` instead of the home directory as the
  fallback folder, the folder named at every start, damaged runtimes replaced, old ones removed, slow installs kept,
  signals never lost, Windows stops the whole npm tree). Before submitting a listing:
  1. Done 2026-12-24: the plugin is locked to a release (`v0.12.0` since 2026-12-26) that has #66's size cap and
     `O_NOFOLLOW` read, and STEP.
  2. Run `scripts/listing-community-plugins.sh` (network): it runs both skills' worked examples against the runtime
     users install; the offline lane runs them against this checkout's source, so only this catches a skill naming a
     command newer than the pinned release.
  3. Start the server once under Antigravity: `mcp_config.json` names the launcher relative to the plugin, without a
     `cwd`, which `agy plugin validate` does not exercise.
  4. The owner's part, per listing (`listings/README.md`): the plugin folder's licence and OpenAI's CLA
     (community-plugins), allowlisting and a verified identity (OpenAI), the portal's Validate and submit (Anthropic);
     a read of `plugins/nuocad/PRIVACY.md`; whether decision 1 in the plan, which still says the launcher runs the
     release "through npx", gets a note that it installs from the lockfile since G6.
  Not blocking: under Codex the folder comes from `PWD`, which is wrong for `codex -C` and often in the IDE or the
  desktop app (the start message names it; `NUOCAD_WORKSPACE` overrides); G3's MCP roots replace that guess.
- **A smaller runtime:** the plugin's install grew from about 90 MB to 180 MB between `v0.1.0` and `v0.10.0`. The user
  interface's libraries (Lucide's icons 50 MB, Base UI 23 MB, React and others) are `dependencies` of the `nuocad`
  package since the T3 Code UI stack, and `nuocad-mcp` loads none of them. Make them optional peers in `package.json`,
  as React already is, in a release, and lock the plugin to it.
- **Effort:** G2 human ~1 day / CC ~1 h; G3 ~2 days / ~2 h. **Priority:** P2. **Depends on:** nothing for G2 and G3.

## P2 — BenchCAD's parts as test cases and as an agent benchmark (the plan)

- **What:** `docs/plans/2026-12-21-benchcad-corpus.md`. BenchCAD 1.0's edit records (CC-BY-4.0; an original part, an
  instruction and the edited part, both as STEP) become recorded sessions held exactly to the reference STEP files,
  with the edit made as an amend or retract and checked for orphans (suspect rows once NuoCAD has them). **Built 2026-12-22:** B0 (the lift
  script, attribution, the selection log), B1 (ten originals and the scorer), B2 (their edits); adding a case is in
  `tests/fixtures/benchcad/README.md`. **Left:** B3 (more records as commands
  are ported, and from the 339 candidates in `selection.md`; `code_gen` parts; QA reads). B4 (the agent-interface eval
  on the corpus) is postponed: BenchCAD is a source of tests for now. B5 (BenchCAD 2.x locally) is dropped. One line for
  a later branch: add `tests/bench/**` to the `fixtures` guard in `.gstack/pregate.json`, because the runner's cases are in
  `scripts/tests/run.sh` (gstack takes a changed guard only from `main`, so it could not ride with the runner).
- **Why:** parts NuoCAD did not design, checked exactly; a measured rate of silent damage by edits, where the figure
  the docs cited (about 64%) could not be found in BenchCAD's paper (2026-12-21); a count of real parts waiting for
  each unported command.
- **Decided 2026-12-22:** the BenchCAD files live in this repository, under `tests/fixtures/benchcad/` with an
  attribution notice (the plan's decision 1); a core set of at most 40 cases (2 s each, 60 s together) runs every
  time, the rest only with `scripts/test.sh --bench` (the plan's "Run time"); no BenchCAD 2.x (decision 2); a
  comparison command as a port (decision 3: `inspect.compare`, ported 2026-12-22); no paid agent runs for now (decision 4).

## P3 — What is left of the constraints between free-form curves

- **State 2027-01-01:** a point on a spline, Tangent of every pair of curves, Curvature (Smooth) between splines and arcs, and
  Concentric with an ellipse are offered (`tests/sketch-curve-constraints.test.ts`). A Smooth whose curves no longer share an
  end is shown as inactive. What stays:
- **Curvature of a fit point spline with an arc** is refused for good while the spline has no tangent handles, as it ends straight
  then and has no curvature to match an arc's. With handles (`sketch.spline.handles`) it is offered.
- **Curvature of a control point spline of degree above 3** (imported, or made with `sketch.insert_geometry`) with anything but a
  line is refused: upstream's `end_curvature` is exact up to degree 3, and NuoCAD's check would refuse the result. It needs
  upstream's formula for any degree.
- **Two curves that meet at two places are held tangent at one of them:** a Tangent names two curves and no place, so the solver
  takes one end by upstream's rule — a point that is an end of both goes first, then an end held on the other curve, then ends
  joined by Coincident. Picking the other end is refused, with the way round it: a short line from that end, and each curve
  tangent to it. The end of a spline that runs back into its own first point is refused for a Tangent too (its start is taken).
  Curvature takes curves only and uses one shared end as well. A place stored with the constraint would hold both.
- **Holding another end of a tangent curve on the same spline later** (Coincident) moves the Tangent to that end, as a Tangent
  stores no place (upstream's rule).
- **Two identical fixed splines with a Tangent between them** report one degree of freedom too many: the named touching point can
  slide along both (`named_first` in `kernel/sketch/src/solve.rs`).
- **Amending an earlier step so that the curves of a Curvature no longer share an end** fails the Curvature step with its reason;
  only an edit later in the timeline shows it as inactive.
- **A point on a spline that crosses itself closely:** the check searches from 64 samples a piece and refused 1 of 24,000 random
  points that were on the curve.
- **About 1 in 80 random sketches does not solve** (17 of 1,400: 35 pairs of curves drawn at random, 40 times each), most of
  them two ellipses or an ellipse or closed spline with a spline. NuoCAD refuses these with a reason and leaves the sketch as
  it was; drawing the curves closer to touching helps.
- **Time:** two fit point splines held tangent take 0.03 s with 10 points each, 0.25 s with 40 and 1.2 s with 100, as upstream
  tries every coordinate by a small step. A drag solves many times, so it stutters from some 40 points on.
- **Effort:** CC S each. **Priority:** P3. **Depends on:** upstream for degree-above-3 curvature and spline drag speed.

## P3 — NuoCAD's own kernel module: OpenCascade behind a Rust and TypeScript API (the sketch solver has its go)

- **State 2026-12-28:** KM1 (the API as types, the changes to today's interface, the comparison for all methods, and the
  scripts that name, fetch and publish a module) is built: `docs/kernel-api.md`. Next is KM2 (the operations in six
  families). **2026-12-29:** all six families of KM2 are moved: solids and
  reads, with the size measured again (`docs/kernel-km2-solids.md`, whose last section lists what it leaves for later), rounds and walls
  (`docs/kernel-km2-rounds.md`), STEP files with solids from meshes and sections with outlines
  (`docs/kernel-km2-exchange-sections.md`), sweeps (`docs/kernel-km2-sweeps.md`, which leaves two questions for the
  owner, both answered), and surfaces (`docs/kernel-km2-surfaces.md`). The module still refuses a STEP body that mixes faces with
  surfaces and faces of triangles alone, which no test has.
  **KM3 (the switch) is built (2026-12-29, `docs/kernel-km3-switch.md`):** the app, the tests and the package run on the
  module. The first module was published on 2026-12-30.
  **KM4 (removing replicad) is built (2026-12-31;** the plan, "KM4 as built"). **KM5's procedure for a new OCCT release
  (`scripts/occt-bump.sh`, with the move to 8.0.2) and KM7 (the app's own code on the new API) are built (2027-01-01;** the plan, "KM7 in more detail").
  - **The joins of `demos/construction-planes` take 70 ms in the module and took 49 in replicad's adapter** (the comparison of a
    join's result with what went in, `docs/kernel-km3-switch.md`). Look at it with the next change to the kernel's sources.
  - **After step KM3 (the switch), a fixed order for the colours of an assembly's STEP file** (owner, 2026-12-29): OCCT takes
    their order from memory addresses (`myMapCompMDGPR` in `STEPCAFControl_Writer.cxx`), so two exports of an unchanged
    design can differ. A patch of OCCT in `kernel/occt/patches/` writes them in a fixed order. The comparison of two
    builds of the kernel ignores the order since step KM3 (`docs/kernel-km2-exchange-sections.md`).
  - **After step KM3 (the switch), the rings that a modelled thread cuts out of a round wall numbered from bottom to top,**
    whatever rounding does (owner, 2026-12-29). Today `bore#2` and `bore#3` go by their centres' x, then y, then z, compared
    exactly, and for an upright bore rounding decides (`docs/kernel-km2-sweeps.md`). Count an x or y that is equal to within
    a tolerance as equal; replay the recorded sessions and look at every name that moves. A saved design may once find
    another ring.
  - **A cone's seam and its tip share a name** (`seam:side:<curve>`), so a construction axis on the seam
    says "a later step changed it" (`docs/kernel-km2-solids.md`). Names stay as they are until after step KM3 (the switch).
  - **A wrap that reaches more than 180° from the line where its sketch touches the wall** can name a side wall after
    the wrong curve (`topology_of` in `kernel/ops/src/sweeps/wrap.rs`): the angle read back from the wall lies between -180° and 180°, that of the sketch
    goes on past it. To see it, wrap a rectangle from 0° to 200°: both its end walls get the name of the one at 0°
    (`side:l3` and `side:l3#2`). One from -150° to 150° is named right.
  - **A reproduction file loses the sign of a zero** because it is written with `JSON.stringify` (`docs/kernel-api.md`,
    "Reproduction files"), so a failure that hangs on `-0` may not repeat when it is run again.
  - **Offset naming of two cylinders with one centre:** when two faces about one axis with one centre (a cylinder inside
    another) are offset together, the second is named and attributed after the first (`side#2`),
    because `carried_topology` (`kernel/ops/src/sheets/topology.rs`) matches by centre.
  - **OOM handle leak in `nk_shapes::add` (`kernel/occt/shim/guard.hxx`):** when a list of shapes is handed out and memory
    runs out while the vector grows, one `nk_shape` handle leaks; very unlikely, older than the rounds-and-walls change.
  - **The bounding box of a smooth patch can be too large:** the crowned dish of the recorded session `surface-tools` reaches
    0.04 mm beyond its 10 mm rim, and its box says up to 0.57 mm (`BRepBndLib::AddOptimal` in `kernel/occt/shim/read.cpp`, with
    OCCT 8.0.1 and 8.0.2 alike, on different sides). To see it, compare `inspect.measure` with the corners of a fine mesh.
  - **A helical wall cannot be thickened:** the kernel reads a radius of curvature of next to nothing (1e-14 mm) off it and
    refuses, since the check looks between the knots of its spline (`kernel/geom/src/curvature.rs`).
- **Step KM2 (the operations), surfaces:** all 21 operations on surface bodies are in the module and agreed with replicad's
  adapter (`docs/kernel-km2-surfaces.md`, 2026-12-29). Left for after step KM3 (the switch): a history of which face came
  from which for the 14 operations on given bodies, what they refuse as not supported yet, and a smooth patch over the rim
  of a round tube drawn as four or more arcs, which the kernel refuses for a cut that is not needed (`in_pieces` in
  `kernel/ops/src/sheets/fill.rs`).

- **What:** `docs/plans/2026-12-27-occt-kernel-module.md`, on the research in `docs/rust-kernel-research.md`. One
  WebAssembly module built in this repository (`kernel/`) from C++ OpenCascade (OCCT), a thin C++ shim, NuoCAD's
  kernel in Rust and TypeScript types generated from it; it replaces replicad and its OCCT build. The Rust API starts
  from today's `GeometryKernel`, may change it, and does not mirror OCCT; the adapter over replicad and
  NuoCAD's own geometry moved from TypeScript to Rust. **The slice of KM0 (the kernel gate) is built and measured
  (`docs/kernel-gate-km0.md`), and the owner said go on 2026-12-28.** The two gates started on 2026-12-27
  (the owner's word, after a first "not now" the same day): KM0 and KS0 run side by side, as three
  pieces of work, and every later step waits for its gate's go, which is the owner's. How step KM0 (the kernel gate) is
  measured is fixed in `docs/kernel-gate-km0-measuring.md` (the slice's 13 methods, the frozen set of tests and
  recorded sessions, the side-by-side harness, the timing script, and the OCCT class list with its C++ file). The steps: KM0 (a gate: a
  slice of about ten methods end to end, measured against replicad's adapter, with the owner's go or no-go), KM1 (the API
  as types, and the changes to today's interface), KM2 (the operations in six families, each checked against replicad's
  adapter call by call), KM3 (the switch), KM4 (remove replicad), KM5 (the procedure for a new OCCT release), KM7 (the
  app's own code on the new API), KR0 (solidcore, upstream's Rust kernel, measured on NuoCAD's own parts after the
  gate's go). Recovery from a crash (a fresh kernel, and the same change retried) is built, in a lighter way than step KM6.
  The sketch solver comes under the same API (decided 2026-12-27).
- **Sketch solver:** KS0 (the sketch solver's gate) ran solidcraft's Rust solver beside PlaneGCS on NuoCAD's tests
  and all 230 recordings. The [report](docs/kernel-gate-ks0.md#what-the-owner-decided) recommended a go with
  solidcraft's geometry kernel included. **The owner said go on 2026-12-28** and accepted its other five
  recommendations: smooth joins off by up to 0.00001 mm; solidcraft's meaning of Equal for two ellipses (both
  half-axes); two slower cases; the 1.62 MB file now, with a try in KS3 at writing the curve functions in NuoCAD's own
  Rust for a file near 0.38 MB; and two fully constrained test sketches up to 0.00017 mm elsewhere.
  **Two faults of the solver are reported and fixed here** (2026-12-28, at the owner's word): a smooth join to a cubic
  spline that was a little off ([#43035](https://github.com/tangency-labs/solidcraft/issues/43035)) and the slow dimension on
  an offset's copy ([#43036](https://github.com/tangency-labs/solidcraft/issues/43036)). Solidcraft has fixed
  both itself, so the patches went with the pin move to `ca999a7d` (2026-12-30).
  **KS1 (sketches in the API) is built (2026-12-28):** a solve is a request of `kernel/api`, with the last solved state
  and the spot grabbed in a drag, without the pattern copies nothing refers to, and `src/sketch/kernel-solver.ts` is
  `SketchSolver` over it.
  **KS3 (the Rust solver in PlaneGCS's place) is built (2026-12-28):** what it did and decided is in the plan, "What was
  built (KS3)". What it left:
  - Publishing the solver's file as a GitHub release (`scripts/kernel/sketch-file.sh --publish`) waits for the owner's
    word. Until then whoever checks NuoCAD out builds it, which takes Rust.
  - The agent plugin (`plugins/nuocad`) still installs PlaneGCS, as the release it pins (0.12.0) needs it. It goes out of
    `scripts/plugin-runtime-lock.sh` when the plugin moves to a release with the Rust solver.
  - Opening a design asks for a sketch's last solved state only where the sketch does not solve from its drawing
    (`lastSolved` in `src/ops/replay.ts`). In a made-up design where each of 800 changes of one dimension asks for it,
    opening takes about 25 s on a busy computer, some 30 ms for each change; one change while editing stays under 0.3 s.
    No design is known that does so, and a limit would leave such a design unsolved, so there is none.

  Stopping a solve waits for three changes upstream ([the report](docs/kernel-gate-ks0.md), "Stopping a solve"); until
  then a request has no budget and no deadline.
  The plan dropped KS2 (building PlaneGCS's C++ in this repository).
- **Why:** the owner's request of 2026-12-27: the best possible Rust and TypeScript API over the original C++, so
  that upstream's bug fixes keep arriving, with the option to replace the C++ by a Rust kernel later. It makes any
  OCCT class reachable (today's build binds 302), gives failures as data and time limits where OCCT allows them,
  removes the hand-written freeing of kernel objects, and gives every failure a debug record (which OCCT call
  failed, what was tried, which build ran).
- **Decided 2026-12-27 (owner):** no third-party wrapper; the API is high level and NuoCAD's, not OCCT's; gaps of
  the C++ are filled in Rust; today's `GeometryKernel` interface may change where both sides gain; good debug
  information when something goes wrong; one API for solids and sketches; the sketch solver is upstream
  solidcraft's Rust solver, used directly, in a file of its own beside the kernel's; PlaneGCS's C++ is not built
  in this repository.
- **Answered 2026-12-27 (owner; the numbers are those of the plan's "Open decisions"):**
  - 7, when this starts: first "not now"; later the same day the word to start, with both gates.
  - 4, what the gate (KM0) must show for a go: confirmed as proposed.
  - 1, the licence of NuoCAD's kernel code, which would sit in the same WebAssembly file as the LGPL library: MIT or
    Apache-2.0, compatible with OCCT's licence. That covers what NuoCAD wrote itself: the six geometry files that
    follow solidcore stay under Apache-2.0 alone, also once they are Rust, in a crate of their own
    (`kernel/geom-solidcore`). The TypeScript types generated from the Rust API take the kernel's licence.
  - 2, where built modules are kept, so that the regular tests need no cargo: assets of GitHub releases.
  - 3, how embedding apps change over from the replicad peer dependencies: no app embeds NuoCAD today, so nothing
    changes over.
  - 6, whether to ask OCCT's vendor about CascadeGeometryLight: no; its repository is watched (below).
  - 8, whether the kernel recovers from crashes by itself: no, then yes on 2026-12-30, and built.
  - 10, the sketch solver: upstream solidcraft's Rust solver, used directly.
  - 11, what happens to saved designs when the sketch solver changes (their sketches are solved again on opening,
    and one that is not fully constrained can come out differently): accepted, because nobody has used NuoCAD for
    real work yet.
  - 5, whether upstream solidcraft's Rust is taken where the kernel fills a gap: no. NuoCAD's TypeScript is
    translated as it is, and the C++ shim is written anew.
  - 9, whether a Rust kernel is measured on NuoCAD's own parts: yes, solidcore first, after the gate's go and
    beside KM1 (step KR0). Each further kernel is asked for again.
- **Asked on the day the work started** (2026-12-27; the plan's section of that name). Answered by the owner:
  the generated TypeScript types take the kernel's licence; what follows solidcore gets a crate of its own; no
  app embeds NuoCAD and no designs made for real work exist, as before. **Not answered, and applied as the plan
  proposes until the owner says otherwise:**
  - what the solver gate (KS0) must show for a go: the plan's proposal is the bar its report is written
    against (settled: the owner said go on that report on 2026-12-28);
  - whether the kernel gate's second result (the slice agrees with today's adapter) needs every method of the
    slice covered by a test and a recorded session: it does, and the owner can strike it;
  - the departure from `design.md`'s premise 1, which counts a thin wrapper over replicad as success: taken as
    accepted with the word to start; nothing was removed before step KM4 (removing replicad).
- **The owner's to do, if wanted:** ask solidcraft's authors whether `cad-geom` and their own additions in
  solidcore's workspace may be used under MIT as well as Apache-2.0. The six files follow code they wrote, not
  NVIDIA's, and one part of it was under "MIT OR Apache-2.0" before it moved into solidcore's workspace (the
  plan, "The geometry that follows solidcore"). A yes makes `kernel/geom-solidcore` smaller; no step waits for
  it.
- **To observe (owner, 2026-12-27: not built, kept in view):**
  - A record of every body outside the kernel (the plan's step KM6, "Crashes and recovery"), so that a design need not be
    built anew after a crash, as it is since 2026-12-30. Worth taking up if crashes are frequent in designs that take
    long to build.
  - Trying another way after a crash (another tolerance or algorithm). Safe only if the step records which way
    built it, so that reopening the design builds the same body; a plan of its own.
  - Ending an operation that hangs. It needs the kernel in a worker of its own under the runtime, and kernel calls
    that can wait for it; a plan of its own.
  - CascadeGeometryLight, the C interface over a new kernel that OCCT's vendor published in December 2026 without
    its implementation: watch its repository for the implementation's licence, for whether fixes keep reaching the
    open-source OCCT, and for commercial terms. Nobody is asked.
- **Related, not on `main`:** a research session of 2026-12-23 collected five OCCT bugs with C++ cases and built
  OCCT 8.0.2 for today's package (`docs/opencascade-bugs.md` on the local branch
  `research/opencascade-project-health`). Its open questions are where that build is hosted, which decision 2
  answers (an asset of a GitHub release; the build is not published yet), and what is reported upstream.
- **Effort:** CC L for KM0; CC M for KS0; CC L for KR0; CC XL for all steps. **Priority:** P3 since the owner's
  "not now" (decision 7). **Depends on:** the owner's go or no-go for the kernel gate (KM0); the sketch
  solver's steps have theirs.

## P1 — Features BenchCAD's parts need, each with the BenchCAD tests it lands with (2026-12-21)

- **What:** the CadQuery of all 17,900 BenchCAD 1.0 parts (106 families of industrial parts) and of its 748 edit
  records, read for the operations NuoCAD's core cannot run yet (the plan's "What BenchCAD says NuoCAD still needs" has
  the method). 12,206 parts (68%) and 469 edit records (63%) need nothing missing. Each feature below is `not_started`
  in the ledger; its port unit lands with its own unit tests as always (porting guide §10) **and** with BenchCAD
  cases from `tests/fixtures/benchcad/` (the plan's corpus) that use it: an original that needs the feature, and the
  edit records of that family that change or add it, held to BenchCAD's STEP files by the plan's checks 1 to 6. The
  lift script then moves those records from "waiting for `<command>`" to kept in `selection.md`; the corpus and its scorer
  are built (2026-12-22), and `tests/fixtures/benchcad/README.md` says how to add a case.
  - **P1 `solid.chamfer`: ported, with its BenchCAD cases** (2026-12-22, solidcraft `b01cd951`: equal distance, two
    distances, distance and angle, `flip`, the tangent chain; `CHANGELOG.md`). It was the largest
    gap: **5,010 parts in 64 families**, and every part of `clevis_pin`, `dowel_pin`, `handwheel`, `sprocket` and
    `double_simplex_sprocket`; 159 edit records (T4 add or remove a feature 48, T5 rebuild 63). In the core set: a
    chamfer added (`user_clevis_pin_much_longer_compute`, `slope_circlip_dim1`), kept under an edit
    (`hex_nut_circle_radius_f130`) and removed (`topup_rm_turnbuckle_remove_chamfer`); optional:
    `t2medplus_pipe_flange_thick_one_tenth_length` (a chamfered flange), and `user_clevis_pin_thicker`,
    `pipe_flange_bore_widen` and `topup_stepped_shaft_hex_socket`, whose parts have no chamfer. **Not covered by a
    case:** two different distances (all 11 forward records that use them and are under 200 kB are dropped, 10 because
    BenchCAD's STEP file contradicts its instruction; `selection.md` says how), and
    `user_bearing_retainer_cap_bigger_collar` (its STEP files are over 200 kB). **Left of the feature itself:**
    - `tangent_chain: false` (only the picked edge) is refused by name: OCCT always chamfers the whole chain.
    - Point picks, `{body, index}` picks and `body` are refused as `solid.fillet`'s are (references name edges).
    - A chamfer larger than a face beside its edge fails naming the edge; upstream carries some of these onto the next
      face (`chamfer_carrying_face`, `crates/kernel-solidcore/src/blend.rs`).
    - **`{all: <step>}` of a step that changed several bodies** is refused for a chamfer; `solid.fillet` rounds the first
      of them, and which that is moves when the step's targets are reordered.
    - A chamfer that runs over a whole hole or boss is refused as one that does not fit, because OCCT drops the feature;
      one that would rightly remove a feature lying entirely inside the bevel is refused with it.
    - **The corner where three chamfers meet** runs to a point since 2026-12-25 (`corner`). It stays flat, with a warning,
      where a side is neither a plane, a cylinder nor a cone (a spline outline), and without one where more than three
      edges meet, or where a fourth, smooth one ends at the corner. Upstream refuses `corner: chamfer` at a corner of inner
      and outer edges; NuoCAD builds it.
    - An angle chamfer on an edge between a flat and a round wall takes off a little more than upstream's: 2 mm at 30
      degrees on the upright edge of a half disc (radius 20, height 10) leaves 6270.33 mm³, upstream 6272.86. With two
      distances they agree.
    - `solid.fillet` still names the rounds of a chain's unpicked edges after a corner or `face:<k>`; a chamfer names
      each after its own edge, which the fillet could take over (it moves the names in saved designs, so it needs a
      decision).
    - **`solid.fillet` lost a hole its round runs over: fixed 2026-12-23.** It keeps the hole, open on the round, as
      upstream does, and fails with the edge's name instead of landing a wrong shape (CHANGELOG "Fillets over holes and
      bosses"). **Left, where upstream builds and NuoCAD refuses** (it never lands another shape silently):
      - A boss that stands on the round: upstream extends it down to the round. NuoCAD refuses, naming the boss.
      - On an inside edge, whose round adds material: a hole the round covers (upstream fills a blind one and cuts a through
        one on through the round) and a boss that stands out of the round (upstream drops it).
      - A notch or slot open at the body's side that the round takes only in part. OCCT fills what should stay of it, so it is
        refused; one the round takes whole goes with it. Upstream keeps the rest of a corner notch, and refuses a side slot.
      - A hole or boss across the seam of a round face (OCCT starts a cylinder's face at +X, so a hole along X in a pin's side
        is one): its opening is no closed line inside the face, so it is not found to be cut again. A quarter turn further
        the same hole is kept.
      - A hole or boss the round's end line only crosses or touches, and a radius equal to a face's width: OCCT mostly
        gives up (`StdFail_NotDone`), as before; two rounds that meet in a full round are `type: full_round` since 2026-12-25. Some of the holes it does round, with the end line bent round the
        hole's rim in several pieces, where upstream rolls on past the hole; that shape is as it was before the checks.
      - A hole whose floor meets the round in a single point is refused by the new checks.
      - A round-bottomed dimple that reaches only a little past the round, up to some tenths of a mm depending on how the
        ball is turned: where OCCT's cut finds nothing to cut there, the fillet is refused instead of losing it.
      - A dimple like that which hangs together with a hole that stays is refused the same way.
      - A tab on the body's end, flush with its top, that reaches further back than the round: OCCT runs the round on along
        the tab's top, as before the checks. On the 40 × 30 × 20 box with a tab at x 39 to 50, y 3 to 20, z 10 to 20, a
        10 mm round takes 920.76 mm³ instead of the 858.41 along the box alone.
      - The other half of an edge that a slot across the body splits in two, when only one half is picked: a round larger than
        the slot is deep runs on past the slot and along that half too, as before the checks. On the box with a slot at x 16
        to 24, 5 mm deep, an 8 mm round on the half from x 0 to 16 takes 444.1 mm³ instead of 219.7.
      - A free-form face is looked at in every span of its spline, up to 160 places each way: on one of more than about 40
        spans (a scan, say) a feature narrower than the gap between two places can still be missed. A round
        that cuts into a bore lofted through 37 sections takes 2 s, 0.1 s before the checks.
      - Where the kernel places an edge off a free-form face, by up to 0.01 mm, a part that stands out of the round by no
        more than that is not told from the kernel's own error.
    - **OCCT never comes back from some fillets** (found 2026-12-23, older than the checks): a box 40 × 12 × 10 with a hole
      of radius 3 from below at (6.5, 9), 3.5 mm deep, so its wall touches the box's back, and a 2 mm round on the rim of
      the hole's floor. The call had not returned after four minutes; it needs a time limit or a check beforehand.
      A chamfer can take as long (found 2026-12-24): 5 mm on `{all}` edges of an L-shaped body whose rounded hole a pocket
      cuts through was refused after nine minutes.
    - **A round larger than the rounded corner it runs over** (8 mm over a 3 mm corner; found 2026-12-23, older than the
      checks): no ball fits there, and OCCT closes the corner with a free-form patch. The body is sound and the patch's
      outline always the same, but how far it bulges depends on the order of the body's edges: 23,046.224 or 23,050.711 mm³
      on the 40 × 30 × 20 box, 23,054.191 in upstream's kernel.
    - **A separate lump of the body inside the material a round adds** at an inside edge (found 2026-12-23, older than the
      checks): it stays a second solid inside the first, the step says ok and the volume counts the lump twice. The checks
      see that the number of solids is the same and that no faces cross; a point of one solid inside another would tell.
    - **The ball in a rounded corner can be named after a hole beside it** (found 2026-12-23, older than the checks): it takes
      the name of the nearest corner within twice the radius, and the rim of a hole counts as one. With corners rounded by
      10 mm and a 2 mm hole at (5, 11), the ball is `blend(side:c1|top)`; when the hole moves to another corner, a feature on
      that face goes along. The corner the rounded edges share would tell, but it renames the face in saved designs. A hole
      that the round runs over no longer does this.
    - **The pieces of a split face can trade names** (found 2026-12-24, older than the checks): the kernel numbers them
      by the position of their centres, X first, and a small change elsewhere can turn that order round. A slot along X
      splits the box's top in two halves level in X; a 2.6 mm hole through the front one moved from x = 20 to 19.7 makes
      that half `top#2` instead of `top`, and a later step on `top` goes to the other half. A general rule (the piece
      that holds the old centre, say) renames faces in saved designs.
    - **The one piece a round leaves on an island can pass its name on** (found 2026-12-24; new with the checks, before
      them the pocket was lost): what a round leaves on an island in a pocket, and the pieces of a pocket's face that a
      round cuts, are named after the faces they end at. Two along the same walls hold a number, which references
      refuse, but one that is there alone has no other to be told from. On a 60 × 30 × 20 box with a pocket (5, 2) to
      (55, 11.5) down to z = 14 and an island from z = 13 to 16.5 drawn by a spline through (10, 10), (18, 4.2), (29,
      8.8), (41, 3), (50, 10) and closed by a line, a 12 mm round leaves one piece at x = 41. With the 4.2 and the 3
      swapped in one change it leaves one at x = 18 under the same name, and a later step on the piece goes there
      without an error.
    - **The volume of a body with a wide hole through a round is off** (found 2026-12-23, older than the checks, and the same
      when the hole is made after the round): OCCT's fixed-order integration, which `volume_of` (`kernel/ops/src/measure.rs`) uses for a body
      without a free-form face, is right to 1e-8 for a 6 mm hole through a 12 mm round, but off by 1e-3 on a 12.1 mm cube
      with an 11.6 mm hole and a 12 mm round (354.57 to 355.97 mm³ instead of 355.07). OCCT's adaptive integration gets that
      one right, in 30 ms. The same applies to any body of flat and round faces only whose edges are curved, which is
      still integrated by fixed order (checked 2026-12-30): a cylinder of radius 10 mm and height 60 mm with a cross
      hole of radius 9.9 mm measures 13597.156 mm³ against 13597.053 mm³ by Gauss–Kronrod.
  - **P2 `solid.move`: ported, with its BenchCAD cases** (2026-12-22, `about` with it; what is left of it is in "Moving
    and mirroring bodies"): whole-part transforms. **103 of the 104 T2 edit records** ("Rotate the
    entire part by 90 degrees about the X axis"; "copying it 50 mm along +X and uniting with the original") need it,
    and no part does. In the core since 2026-12-22: a compound and a diagonal rotation
    (`t3medplus_pipe_flange_compound_z45_x30`, `t3medplus_stepped_shaft_rot_diag60`) and a copy joined to the part
    (`t3medplus_tee_nut_array_x2_close`), and with a chamfer before the move `topup_rot_hex_nut_rotate_X90` and
    `t3med_gridfinity_bin`.
  - **A helix: `solid.coil`, `solid.thread` and `solid.hole`'s `modeled: true` are ported** (2026-12-22): CadQuery's
    `makeHelix` swept, in 405 parts of 4 families; 13 edit records. In the corpus's optional set:
    `torsion_spring_circle_radius_f130` (T1, the wire radius) and `torsion_spring_circle_radius_f130_compute` (T4, the
    legs removed). `t2med_torsion_spring` is dropped, its file contradicts its instruction. The records of a threaded
    `bolt` and `pan_head_screw` are dropped too: their groove is no screw thread (the plan's "What B1 found").
    `worm_screw`, a true screw of a trapezoid, is wound from a sketch's profile
    (`topup_worm_screw_top_slot` and `topup_worm_screw_top_slot_rev`, T4, a slot added and removed; optional set, their
    files, 371 kB, inside the 500 kB accepted for threads, owner, 2026-12-22). Three more of its records are candidates.
  - **P2 `solid.shell`: ported, with its BenchCAD cases** (2026-12-23, solidcraft `b01cd951`): **330 parts, every part of
    `enclosure` and `sheet_metal_tray`**; 12 edit records. In the core: `enclosure_box_z_f130` (T1, a box dimension under
    the shell), `t2med_enclosure` (T3, the wall from the height), `enclosure_box_z_f130_compute` (T4, the shell removed)
    and `sheet_metal_tray_box_y_f70` (T1). The two T5 records are over 200 kB. What is left of it is in "Shell: what the
    2026-12-23 port left".
  - **P2 offset and angled construction planes: done 2026-12-22, commands and cases.** CadQuery's
    `transformed(offset=…, rotate=…)` workplanes, in **8,283 parts of 62 families**, are `construct.plane.offset` and
    `construct.plane.at_angle`; what the port left is in "Construction geometry: what the ports of
    2026-12-22 and 2026-12-27 left". The
    cases whose edit moves an offset plane: `pan_head_screw_extrude_f130` (T1, the slot's depth),
    `t2med_pan_head_screw` (T3, the shank from the head) and `t2med_table` (T3, the legs from the top's length). No
    case turns an angled plane: the one record that does, `t_pipe_fitting_cylinder_radius_f90_rev`, is dropped in
    `selection.md` with the reason, so `tests/construct-plane.test.ts` holds that command alone.
  - **Twist on `solid.sweep`: ported 2026-12-23, with two BenchCAD cases** (2026-12-24, both optional). CadQuery's
    `twistExtrude`, **every part of `twisted_drill` (156)**; 6 edit records. All six are over the corpus's 200 kB: the STEP
    files of `twisted_drill_circle_radius_f130` (T1) are 336 kB and those of `t2med_twisted_drill` (T3, the twist from the
    depth) 258 kB. NuoCAD built and edited both on 2026-12-23: volume within 5e-6 and area within 1e-5 of BenchCAD's
    files. They take 37 and 52 s, so they are in the optional set (`scripts/test.sh --bench`, with `--limit 300` on a
    busy machine). *(Decided 2026-12-24)* This family may take up to 500 kB, as screw threads may (2026-12-22).
  - **P3 `solid.mirror`** (step K2 of the extensions plan; **ported 2026-12-22, with its BenchCAD
    record**): only 3 edit records (T2 "Mirror the entire
    part across the YZ plane and union it"), since BenchCAD mirrors in the sketch (`mirrorY`, which
    `sketch.mirror` covers). In the core: `t3med_parallel_key`. The other two
    (`t3medplus_waffle_plate_mirror_pair_yz`, 224 kB, and `t3med_coil_spring`, 2.6 MB) are over the corpus's 200 kB.
  - **The primitives `solid.box`, `solid.cylinder`, `solid.sphere`, `solid.torus`: ported 2026-12-23** (what is left is in
    "Basic solids: what is left"): **11,431 parts (64%)** use one; each was a sketch and an extrude or revolve already, so
    nothing waited, but they shorten an agent's build (B4, the agent eval of the plan, counts calls). Two core parts are
    built again from them, with their edits: `battery_holder_cylinder_radius_f130` (5 calls for 12) and `t2med_table` (8
    for 15), whose measures did not move (`tests/basic-solids-benchcad.test.ts`). The other calls files stay as they are.
- **To confirm, not a gap:** CadQuery's `sweep(isFrenet=True)` (986 parts, 7 families) against NuoCAD's
  `orientation: "perpendicular"` on a non-planar path other than a helix (a helix is `solid.coil` with `end_cut: square`,
  confirmed 2026-12-22). Partial revolves (`revolve(180)`, 545 parts), `both=True` (symmetric extrude), `taper=`, counterbored and
  countersunk holes (`cboreHole`, `cskHole`) and sketch patterns (`rarray`, `polarArray`) are ported.
- **Why:** real parts chosen by others say which missing commands matter most, beside the ledger's order: chamfer
  blocks more parts than all other gaps together. And each port then proves itself on parts it did not design.
- **Effort:** per feature, its port unit plus about half a day for its BenchCAD cases. **Depends on:** B0 and B1 of
  the plan (the lift script, the corpus and the scorer) for the cases; the ports themselves depend on nothing new.

## P3 — Solid patterns: what the port left

- **What:** `solid.pattern.rectangular`, `solid.pattern.circular` (K5 of
  `docs/plans/2026-11-18-extensions-mesh-assemblies.md`, "Solid patterns (K5)") and, since 2027-01-01, `solid.pattern.path` are
  ported. **`solid.pattern.path` has no dialog yet** (upstream: Pattern on Path): agents reach it, and its Edit Feature in
  the app is missing. Refused by name, each with what to use instead:
  - `components` and `occurrences` (placing a component again: `occurrence.copy`).
  - `reference1`, `offset1`, `reference2`, `offset2` (To Object: the last copy at an edge, a face or a plane).
  - `skip_members` (leaving out one of several objects of a copy), `body_name`, `body_name_template` and
    `body_name_start` (`body_names` names the copies).
  - `skip`, `join` and `body_names` with `faces` (as upstream): copies of faces are all made, on their own body.
  - Features that are an intersect, `solid.shell`, `solid.thread`, `solid.remove`, `solid.split_body`, a full-round fillet, a
    move or mirror that keeps its body, or a pattern of faces (refused upstream too). A pattern of bodies: its copies go in `bodies`.
  - More than 100 features in one pattern, and more than 1000 repeats of them.
  - More than 1000 instances (upstream: 10,000): each copy is a body or a tool of its own, and OCCT is far slower there.
- **Features, where a copy differs from upstream's:** a copied emboss or engraving is the original's shape moved, where
  upstream lays the text on the face it finds there; a rounding of all edges of a body (`{all}`) is copied only with the
  feature that made the body; a hole copied over an opening that the hole itself or an earlier copy made starts on the
  floor of that opening, where upstream starts where the hole started (#23613, #36915).
- **Bodies in separate pieces:** where a copy stands apart from the body it is joined to, or a cut parts one, upstream makes
  each piece a body of its own; NuoCAD keeps them in one body, as its booleans do, with the same volume in all. In one
  random design (a boss joined to a plate and a new body beside it, both turned about an axis with `join`) upstream left
  two overlapping copies unjoined, where NuoCAD joins them.
- **`solid.hole` by itself, found by 720 random designs against upstream's command line (2026-12-25; it was so before the
  patterns):** the part of the drill above the face it starts on cuts what hangs over that face, such as a boss or another
  body beside the hole; upstream leaves that material alone. A 100 x 60 x 10 plate with a box joined at [-38.98, -0.47,
  9.32], 9.06 x 7.56 x 11.27, and a hole of 5.04, 3.83 deep, at [-29.97, -1.92, 10] loses 77.21 mm³ to the hole instead of
  76.41. And a hole whose point lies in the plane of a face but over an opening in it is refused ("is not on a face of a
  body") where upstream drills it from that plane.
- **The dialogs:** upstream shows a marker on every copy in the view to click it out; NuoCAD's has a field, Instances to
  skip. The drag arrows for the spacing and the extent are missing, as is the Path type. A direction is taken from an edge
  as it is, as upstream's command takes it: it does not follow the edge.
- **Where to start:** `src/ops/bodyPattern.ts` (`PATTERN_LEFT_OUT`), `src/ui/dialogs/solidPattern.ts`; upstream
  `crates/engine/src/cmd/features.rs`, `crates/ui-egui/src/pattern_skip.rs`.
- **Effort:** S to M per item. **Priority:** P3. **Depends on:** nothing.

## P3 — Moving and mirroring bodies: what the 2026-12-22 port left

- **What:** `solid.move` and `solid.mirror` are ported for bodies (CHANGELOG "Move, copy and mirror bodies"). Refused by
  name, each with what to use instead:
  - `solid.move`: `occurrences` (copying placements of components: `occurrence.copy`), `carry` and `leave` (construction
    geometry that goes along or stays: upstream takes a plane along only when `carry` names it, and axes and points built
    on the bodies unless `leave` does), `body_name` and `body_names` (`name` names one copy),
    `origin` beside `about` (upstream keeps it as a fallback for a lost `about`; NuoCAD puts the step in conflict, to be
    answered by another edge or face).
  - `solid.mirror`: `features` (upstream's Mirror of features; patterns of features, 2026-12-25, can now replay a feature's
    tool elsewhere), `components` (`component.mirror` does that), and `placements` (one of several placements of a
    body).
  - An amend cannot turn a move into a copy, or a joined mirror into a new body, or back: retract the step and make another.
- **The dialogs:** upstream's Move/Copy also has the Free Move, Point to Point and Point to Position types, the triad
  in the view and the switch to moving components. NuoCAD's has typed distances, an angle and a picked axis line. A move
  given as a matrix has no Edit dialog.
- **Paste New** (`component.paste_new`): a move made outside the copied component of a body in it is frozen into the copy,
  so the copy has the right shape but not the earlier features (its notice says so). Upstream brings the move in as the
  copy's own step (`component_clone_external.rs`, `FeatureKind::Move`): a mode of `bringModeOf` in `src/ops/pastenew.ts`.
- **Paste New of a copy step whose original is elsewhere is refused:** a 10 mm box "Cube", `solid.move` of it with `copy`
  (or a pattern of it), a component Arm, `component.move_features` of the copying step to Arm, `component.paste_new` of
  Arm: "copied feature failed: … component … is not on the path", and nothing is changed. With `component.move_bodies` of
  the copy in place of `move_features` it works. The pasted step is given the new component as its own, which comes after
  it in the log (`src/ops/cadops.ts`, `component.paste_new`). Found in the review of the solid patterns, 2026-12-25.
- **Differences to know:** a mirror whose image does not touch its body, joined, stays one body in two pieces with a
  warning, as NuoCAD's booleans do.
- **As upstream, though it can surprise:** Mirror's Operation starts on Join when the body reaches the mirror plane, also
  for a body of several detached pieces none of which touches the image; and with an `axis` square to the picked `about`
  line, the line's own direction decides which way the turn goes.
- **Where to start:** `src/ops/bodyMotion.ts` (`MOTION_LEFT_OUT`), `src/ui/dialogs/bodyMotion.ts`; upstream
  `crates/engine/src/cmd/features.rs`, `crates/ui-egui/src/dialogs_move.rs`.
- **Effort:** S to M per item. **Priority:** P3. **Depends on:** nothing: `carry` and `leave` have the
  planes, axes and points they name since 2026-12-27.

## P3 — Shell: what the 2026-12-23 port left

- **What:** `solid.shell` is ported (`src/ops/shell.ts`, solidcraft `b01cd951`) with its tool and dialog. Refused by
  name, or different from upstream:
  - **Faces by a world point** and a `name` of the feature: a shell names its faces by step and role, and only bodies
    have names. A face twice in the list is refused, and the list ends at 1000 faces (upstream: 4096).
  - **A result in several pieces stays one body,** with a warning. Upstream makes a body of each piece.
  - **Faces of another component,** surface bodies and mesh bodies.
  - **Bodies with a modeled thread or coil:** shell the body before the thread is cut.
  - **A body in several pieces, walls outside or on both sides, where one piece's walls reach another's.** Each piece is
    shelled on its own; joining their walls is not done.
- **Shapes OCCT cannot offset.** Each is refused with its cause, never landed wrong:
  - a wall on a spline through fitted points, whose curvature jumps (a control-point spline works), and on many free-form
    lofts;
  - a wall round the pointed bottom of a drilled hole, refused before OCCT tries it for minutes (a flat bottom works, and
    so does a solid cone's own point);
  - walls thinner than 0.001 mm;
  - walls into the body round three or more round blind holes that run into each other or into a side's (through holes,
    pockets with corners and one or two such holes are tried, and the first two mostly work);
  - walls into a part turned by less than a full turn, where a cone of it is so narrow that the walls on the two flat ends
    close the hollow off (`pinched_cone`): OCCT's offset did not return from it in 14 minutes, and nothing can stop it. Of
    170 random turned parts, 10 were such and 4 more that would build in 2 to 3 s are refused with them;
  - a solid turned by exactly 180° about its own edge, closed: refused as "walls that run into each other", which is not
    the cause (probably the two flat halves that lie in one plane). To see it: a half cylinder of radius 20 and height 30,
    shelled closed at 0.2, 1 or 2 mm. At 179° it works;
  - a sweep with a twist: refused with the wrong reason, a modeled thread or coil to cut after the shell (`has_screws`
    takes the twisted walls for a screw's). To see it: a 20 mm square swept 40 mm with a twist of 90°, shelled at 1 mm;
  - a body with a closed cavity inside, such as a closed shell's result (one with an opening works);
  - a wall exactly as thick as a round's radius, and two walls that would only just touch;
  - an opened face that runs smoothly into rounds on several sides, with walls outside or on both sides;
    `tangent_chain` opens the rounds as well;
  - an opened face that runs smoothly into a round and leans against another wall beside it: the opening is cut straight
    out there and would thin that wall, or leave a lip beside the round (up to about 1 mm at a draft of 10°; at 1° and 2° the
    lip is smaller and let through: 12 mm³ on a 60 mm box);
  - an opened curved face, unless the walls beside it meet it at an edge and go on past it;
  - walls outside or on both sides of rounds that meet at sharp corners, as when the four top edges of a box are rounded
    and its upright ones are not (inside works, and so does rounding the upright edges too).
- **How a wrong result is found:** `checked` (`kernel/ops/src/shell/check.rs`) tries points all over the walls (`kernel/geom/src/shell_samples.rs`, up to 3000),
  since OCCT can leave a whole room solid and report success. On a very large body with very thin walls the points lie
  farther apart, so a room smaller than that could be missed.
- **OCCT can trap on an offset that has no answer.** The shell is then refused and the kernel starts again by itself
  (2026-12-30; before, the process built nothing more until it was restarted). `kernel/ops/src/shell/ways.rs` leaves out the
  offsets known to trap: with no room for a cavity, without intersections where walls meet, and the cavity between three
  or more blind holes whose walls run together (`crowded_holes`; it trapped on one plate in eight there and built one shell
  in a hundred). About 1600 random plates with holes then ran without a trap. **Still open:** blind or through holes and
  round bosses packed closer than two walls trapped on 6 of 1,102 plates. *(Decided by the owner, 2026-12-24)*: a known
  limit; refusing them would turn away 87 of those plates that build. One that traps: 100 × 60 × 14.8 mm, flat holes of 6.6 mm at (65.1, 35.6) 6.3 deep and (55.4, 45.3) 8.4 deep,
  bosses of 6.6 mm, 4 mm high, at (74.8, 35.6) and (65.1, 45.3), opened at the top with 2.8 mm walls.
- **A check that is never made:** `faces_apart` (`kernel/ops/src/shell/source.rs`) measures between points when OCCT fails to
  find the nearest points of two faces, but between two faces about one axis or centre OCCT can answer "infinitely far"
  instead of failing. A wall that came out too thin round a bore could pass `checked`. No such part is known. A chamfer has
  the same gap: "infinitely far" counts as clear where it looks whether a bevel runs into another face, and a corner's point
  into another part.
- **Slow:** an outward wall on a control-point spline builds quickly, but measuring the result takes 17 to 24 s: the
  existing volume integration (`volume_of` in `kernel/ops/src/measure.rs`) is slow on offset splines. It was not changed.
  Countersunk holes take OCCT's offset longer the more there are: four of them 15 s, one half a second.
  Some refusals take long, and block every document meanwhile: turned parts of less than a full turn 7 to 32 s (as the
  profile (0, 0) (10.5, 0) (10.7, 19.7) (10.7, 38.9) (0, 38.9) turned by 270°, closed, 2 mm), and with a waist up to 95 s
  ((0, 0) (14.6, 0) (7.6, 12.3) (7.5, 31.7) (16.4, 49.1) (0, 49.1) by 180°, closed, 3 mm). Some that build are slow too: (0, 0)
  (9.1, 0) (23.7, 10.1) (23.6, 26) (0, 26) by 300°, closed, 2 mm, 53 s. Also refused slowly: an L-bracket with an 11.4°
  draft and rounds, opened at a round with 4 mm walls outside, 171 s.
- **Two hollows of one face may swap their names when the body is turned.** Where a wall's inner side is in two parts, they
  are numbered by where they lie (`piece_order` in `kernel/ops/src/shell.rs`), as split faces are everywhere in NuoCAD, so what stands on one can
  move to the other without a conflict. To see it: a 60 × 30 × 20 mm box with a 10 mm slot off its middle that leaves a 3 mm
  floor, turned by 10°, shelled closed at 2 mm, and a `surface.offset` on one of the two inner floors; amend the turn to 190°:
  the offset goes from 416 to 676 mm². The rims of an opened face are numbered by the face's own edges and stay.
- **In a construction replay the walls appear at once;** they do not grow as an extrude does.
- **Why:** BenchCAD's 330 shelled parts are plain boxes and need none of this. The refusals matter for organic parts.
- **Where to start:** `kernel/ops/src/shell/ways.rs`: a new way to build a wall joins the others there, and `checked`
  (`shell/check.rs`) judges it like them.
- **Depends on:** nothing.

## DONE (2026-12-24, v0.10.0) — A linked STEP file with a cone on it cannot be updated

- **What:** `faceDescriptors` (then in `src/kernel/replicad.ts`, now `face_descriptors` in `kernel/ops/src/faces.rs`) handles cones and toruses by sampling
  circles on the surface without calling `adaptor.Cone()` (`CHANGELOG.md` under `v0.10.0`).

## P3 — Compare Bodies: what the port left out (2026-12-22)

- **What:** `inspect.compare` and its dialog (SOLID › INSPECT › Compare Bodies) are built, without:
  - **`color`** (upstream: the faces that differ painted red and green, one undo step), refused by name. NuoCAD's reads
    never change the design, so it would be a command of its own or an "Apply colors" button that sends
    `appearance.assign` for the faces the reply names (`faces_a_named`, `faces_b_named`).
  - **A further place of a component's body in the dialog.** A pick names the body, not the place, so the dialog
    compares first places only, says so, and refuses a click on a further one; an agent names any place ("Block (Bracket:2)").
  - **Exact volumes for very detailed bodies:** above 300 faces together, or with very detailed free-form faces, the
    volumes come from the meshes (within about 1 %) and the reply says so, because OCCT's cut can take minutes there and
    cannot be stopped.
  - ~~**A name for one of two faces that share centre and direction**~~ **Done (2026-12-24, v0.10.0):** both faces are
    now named (`src/ops/replay.ts` `facesNamed`, `tests/compare.test.ts`).
- **Effort:** human S / CC S each. **Priority:** P3. **Depends on:** nothing.

## P3 — Compare Designs: what is left (2026-12-25)

- **What:** `inspect.compare_designs` and its dialog (SOLID › INSPECT › Compare Designs) are built
  (`docs/plans/2026-12-25-compare-designs.md`), without:
  - **A file for an agent in the open tab or the desktop app.** Agents there have no file paths, so they compare
    revisions of the open design only. `nuocad-mcp` takes paths; the dialog takes picked files.
  - **Looks, materials, part properties and sketches.** Shapes, places and steps are compared; a body that only got
    another colour is unchanged, and the step that coloured it is listed without a body.
  - **Measuring on the exact faces.** Bodies are compared as fine meshes, as `inspect.compare` does; upstream measures on
    the faces themselves.
  - **The unchanged part of a changed body's surface** in `pieces` (upstream returns both parts and closes the seams
    between them). The dialog draws the differences over the design, so it does not need it.
  - **Cancel** for a running comparison in the dialog. It stops by itself after 300 s with an error.
  - **A strict time limit.** The 300 s are checked between bodies, not while the two designs are rebuilt or while one
    body's changed surface is split up, so two very large designs can hold the CAD worker longer. It needs a clock passed
    into the replay.
  - **Long values.** A step's old and new values are shown as JSON text cut at 200 characters.
- **Watch:** upstream's open pull request #37339 adds `solidcraft-cli compare`; when it or a command lands, take over its
  id and words where they differ.
- **Effort:** S each, the exact faces M. **Priority:** P3. **Depends on:** nothing.

## DONE (2026-12-24, v0.10.0) — A named face can be taken for another after a later step (2026-12-23)

- **What:** Fixed in `src/ops/replay.ts` (`faceIndexOn` / `survivingPieces` / `piecesOf` using `kernel.facesShare` and
  `kernel.faceStays` across intermediate material changes; `tests/clearance.test.ts`, `tests/requirements.test.ts`,
  `CHANGELOG.md` under `v0.10.0`).

## P3 — Commands on finished bodies: what is left (2027-01-01)

- **What:** the commands of `src/ops/commands/bodySteps.ts` and `solid.pattern.path` are built for agents
  (`docs/plans/2027-01-01-agent-cad-commands.md`, with what differs from upstream for each). Left out, each refused by name:
  - **Dialogs for them.** The app shows these steps in the timeline and rebuilds them, but has no tool that makes or edits
    one. Upstream has a dialog for each.
  - **`solid.bounding_solid`'s `component`** (upstream's envelope: one box round all that is placed in a component, in every
    placement). Upstream's clearance and interference checks leave envelopes out unless asked (`envelopes: true`), one
    component has at most one, and a bill of materials doesn't count it. All of these would have to know it
    (`crates/engine/src/cmd/envelopes.rs`, `clearance_tests.rs`, `interference_tests.rs`).
  - **`solid.solid_sweep`:** a whole ring carried across its own axis, a screw of a solid with holed flat faces or round
    faces (but a ball), and a path along a body's edges (upstream: `path_edges`). A bar screwed over two turns takes
    about 15 s, as every turn is joined to the last.
  - **`solid.offset_face`** of a flat face beside a round groove, past the widest place of the groove.
  - Joint origins as sides of `solid.align`: NuoCAD's joints stand on faces, edges and frames and have no origins of their own.
  - Reading these features from a solidcraft file (`src/solidcraftImport/features.ts` names them as left out).
- **Effort:** M for the dialogs (one table can serve most), M for the envelope, L for the ring. **Priority:** P3.
  **Depends on:** nothing.

## P3 — Basic solids: what is left (2026-12-23)

- **What:** `solid.box`, `solid.cylinder`, `solid.sphere` and `solid.torus` are ported from `b01cd951`, `solid.cone` and `solid.wedge` from `ca999a7d`. Left out, each
  refused by name where a call can ask for it:
  - **A cylinder's and a cone's `references`** (a cylinder that stands at typed distances from two straight edges of a face, or on a
    circle's centre, and follows them). `solid.hole` refuses the same input, so one resolver should serve both.
  - `keep_removed`, `new_component` with `component_name`, `participants`, and `touching: separate` (upstream's default for
    a join), as the other solid commands refuse them. A box's `turn` is refused in a call: only Paste New writes it.
  - **In the dialogs:** the Point input takes a flat face, a corner or a spot on a curved face. Upstream's also takes a point
    on an edge, a sketch's point and the origin, and its placement marker can be dragged in the view.
  - **Edit Feature on a solid moved since** (`solid.move`): a face picked for its place is read where the body is now.
  - **A face selected before the command starts**, on a component that stands in several places: the dialog opens without a
    place, as a selection does not say which of them was clicked. A click with the dialog open does.
  - **A cylinder's axis typed as expressions** is replaced by numbers when a face is picked, also when it already points
    that way: the dialog has no parameter values to compare with.
  - **A file edited by hand so that a cut records another body's step** opens without a warning and cuts that body. A number
    of bodies that does not match, or a record that is no list of steps, is refused (`targetsDamaged`,
    `src/ops/replay.ts`).
- **As upstream has it** (`box_corner`, `crates/ui-egui/src/dialogs.rs`; owner, 2026-12-23): a box lies along the design's
  axes, so one placed on a sloped face is centred on the spot clicked and sinks into the body by half. `solid.move` turns
  it. A face that leans by less than 0.0026° counts as flat, so the box stands on it.
- **An agent's save can overwrite its file with another client's design** (`file.save` without a path, `src/mcp/files.ts`):
  the file commands do not notice a design that another client of the same runtime opened. The app does
  (`leaveDocument`, `src/ui/store.ts`). It needs a program that embeds NuoCAD and lets the app and `nodeFileHandlers`
  share a runtime: the `nuocad-mcp` server has one of its own. P3; `Snapshot.document` and the log's `document` tell
  the designs apart.
- **Three older faults that basic solids share with an extrude and a revolve** (found in review, 2026-12-23 and 2026-12-24;
  all on `main` before, P2):
  - **OCCT now and then answers a cut or a join with a wrong solid:** 28 of 45,000 steps in chains of half and quarter cuts
    through a cylinder's axis, an extruded circle's as well as a `solid.cylinder`'s. Cut y > 0 up to z = 4 from a cylinder
    of radius 10 and height 6, then x > 0 and y < 0 from 2 to 6: the whole body is gone. `BRepAlgoAPI_Cut` itself answers
    so, before the faces are merged, with any fuzzy value and option. Such a step is refused (`WRONG_SOLID`,
    `kernel/ops/src/boolean.rs`), where a right solid would be better: the same tool in two halves mostly gives it. Pairs of
    random boxes, cylinders, balls and rings give a wrong or no solid 2 to 3 times in 100. Not checked are bodies with a
    free-form face, whose volume takes OCCT seconds, an overlap under a ten-thousandth of the bodies, about as far as
    OCCT's volumes can be off, and a solid of which only a part is wrong: its volume is one such bodies can leave. Seen
    once, and one right cut refused, in 1,900 steps of tubes with walls of 0.002 to 0.1 mm, both at 0.002 mm.
    A ball cut open and joined whole again is refused about 1 in 20 of the cuts a new ball takes ("not a valid solid");
    a ring is made anew then (`with_seams`), which could be done for a ball too.
  - **Names numbered by position can swap when a body moves or changes size:** two faces, edges or corners of one name
    straight above one another or round one centre (a ball slotted through its middle, the poles of a revolved ball, the two
    halves of a cylinder's wall cut across, extruded or basic, the ring and the disc beside a round groove) are numbered by
    X, then Y, then Z, and X and Y differ by rounding alone.
    A step that refers to one of them (an extrude up to a pole, a modelled thread on the upper half) then goes to the
    other: a cylinder of 20 mm made 23 mm high has its thread at the other end. A requirement does not: it records how
    the one picked lay among them at the step that numbered them (`PickedFace`, `src/ops/sources.ts`), which the steps'
    references could do too. A whole `solid.sphere` is right. A tolerant order would swap the names in designs saved before, which
    is allowed since 2026-12-31 (no backwards compatibility in the alpha): `number_duplicates` in `kernel/ops/src/names.rs`.
  - **A cut on a mirrored component's body can be lost:** the mirrored body waits for every step of the component it
    mirrors, so a step added there later puts it after the cut in the replay. A cut or a move that names it fails (one
    that lists its step with others leaves it out with a warning); one that cuts
    every body passes it over without a word (`bodyStepsBefore`, which cannot simply list `component.mirror.body`: a cut in
    the source would wait for itself, `src/ops/replay.ts`). To see it: mirror a component, draw a second box in the
    mirrored one, cut all of its bodies with one box that names none, then add a ball to the component mirrored: the
    mirrored body is whole again.
- **Differences to know:** a size that defines a parameter (`h = 20`) places the box by the parameter, where upstream
  places it by the value and the box leaves the face when `h` changes (owner, 2026-12-23);
  a radius and a diameter together, or a corner and a centre, are refused, where upstream takes
  the radius and the centre.
- **Where to start:** upstream `crates/engine/src/cmd/features.rs`, `crates/ui-egui/src/primitive_placement.rs`.
- **Effort:** M for `references`. **Priority:** P3. **Depends on:** nothing.

## P3 — Coils and threads: what is left (2026-12-22)

- **What:** `solid.coil`, `solid.thread` and `solid.hole` with `modeled: true` are ported from `b01cd951`. Each option
  below is refused by name, or differs from upstream as said:
  - **Coil:** an axis taken from an edge, a face or a sketch line (give `base` and `axis`); `keep_removed`;
    `new_component`. All three of `revolutions`, `height` and `pitch` together are refused. A sketch's profile whose
    turns touch or overlap is refused as a wire's are (upstream unites them), and so is one of more than 800 walls,
    its curves times the turns (400 when it joins, cuts or intersects).
  - **Thread:** several faces in one step (`faces`), a thread up to a face or a plane (`up_to`), runouts (`ease_out`,
    `ease_in`), chamfered tips (`tip`, `chamfer_angle`, `chamfer_depth`), a groove each way (`hand: both`), buttress
    flanks (`steep_flank`), a printed thread's `clearance`, taper threads (R, Rc, NPT) and the trapezoidal series. A
    length or an offset without `from` on a wall with two free ends, or none, is refused.
  - **A class on a modelled thread** is refused: the groove is cut at the basic size. Upstream sizes it to the middle of
    the class.
  - **Turns:** at most 200 for a coil of its own, 100 for a coil that joins, cuts or intersects and for a modelled thread,
    200 for all the grooves of one step (upstream: 190 turns a thread). OCCT's boolean takes 50 to 80 ms a turn, the
    picture as much again, and it cannot be stopped. A thread's turns count once a start (owner, 2026-12-22): M10, 50
    turns took 4 s with one start and 26 s with four, so 4 starts have 25 turns at most. Cutting the starts one after
    another was no faster.
  - **A shaft turned down to the thread's size** keeps a tiny step at a chamfered end, where upstream moves the face; a
    wall that is not a whole cylinder is not filled up to a larger thread.
  - **A cosmetic thread is not drawn** in the viewport, as a tapped hole's is not; `get_state`, the feature list and the
    dialogs show it.
  - **Edit Coil on a coil moved since** (`solid.move`): an axis taken from a wall in the view is read where that wall is
    now, not where it was when the coil was made. Edit Thread takes the end clicked back before the move.
  - A thread pasted into another component without its body is frozen (it does not bring the body along).
  - **A modelled tapped hole that ends exactly where an older bore of the same diameter begins** is refused by the
    kernel's boolean ("Courbes non jointives"); a hole that overlaps the bore by a little builds.
- **Why:** runouts and chamfered tips are what a turned bolt has; a class and a clearance are what a printed thread needs.
- **Effort:** human M / CC M in all. **Priority:** P3, the class and `clearance` first. **Depends on:** nothing.

## P2 — Paste New copies what a step holds now, not how it was given (2026-12-22)

- **What:** `component.paste_new` writes a copied step's parameters as the numbers they have at that moment, so a copy no
  longer follows a parameter its original follows (`diameter: "shaft_d"` lands as `8`). It holds for every command (holes,
  fillets, coils, threads alike) since Paste New was built.
- **Fix:** copy the parameters as the log holds them where the copy lands in the same design (the parameters are the
  design's). Check upstream's `paste_new` first.
- **Effort:** human S / CC S. **Priority:** P2. **Depends on:** nothing.

## P3 — Selection tools: what the port left (2026-12-27)

- **What:** See [what the selection tools port left](docs/plans/2026-12-27-selection-tools.md#left). Select Other
  stays closed while a constraint tool or Dimension is active in a sketch. Upstream lists what the tool takes
  (`tool_picks` in `select_other.rs`). `view.pick` names no sketch regions, curves or points, placements or construction
  geometry. Edit Dimensions only shows values to a person. An agent changes them with `amend` or `sketch.toggle_driven`
  with `sketch`. The pick filters and lasso have no agent commands either. They only affect clicks and drags, and
  an agent names what it selects.
- **Effort:** S each.

## P2 — Every feature still to build: BenchCAD's needs and all of upstream's `not_started` units (table, 2026-12-22)

- **What:** one table of what NuoCAD does not have yet. Its first group is what BenchCAD's parts need (the section
  above, with the BenchCAD records each lands with); then every unit the port ledger
  (`docs/solidcraft-port-ledger.json`, pin `ca999a7d`, 2026-12-30) marks `not_started`, grouped by feature. The
  table lists all 139 units once each: 122 commands and 17 features (upstream's `FeatureKind`, a feature's record in
  the design file, marked "(feature)"). "BenchCAD" counts parts (families) and edit records of BenchCAD 1.0 that
  use the feature; "—" means BenchCAD uses none. Priorities come from the sections that track a row; "—" means none
  is set yet.
- **Not every row is a feature to build:** some upstream commands, such as the
  camera ones, may stay unported because NuoCAD's `view` tool or UI does the same through other means; the ledger
  still lists them.
- **Kept current:** regenerate the table when the pin moves or a unit is ported; the BenchCAD column comes from the
  lift script's `gaps` mode once the plan's step B0 (the lift script) exists.

| Feature | Upstream units `not_started` | Units | BenchCAD: parts (families); edit records | Priority |
|---|---|---|---|---|
| **Solid features** | | | | |
| Draft | `solid.draft`, `Draft` (feature), `solid.parting_draft`, `PartingDraft` (feature) | 4 | — | — |
| Dome | `solid.dome`, `Dome` (feature) | 2 | — | — |
| Joints for flat stock: finger joint, tab and slot, dogbone, living hinge | `solid.finger_joint`, `FingerJoint` (feature), `solid.tab_slot`, `TabSlot` (feature), `solid.dogbone`, `Dogbone` (feature), `solid.living_hinge`, `LivingHinge` (feature) | 8 | — | — |
| Lattice (cell grid) | `solid.cell_grid`, `CellGrid` (feature) | 2 | — | — |
| CAM | `solid.cam` | 1 | — | — |
| Body commands | `body.edge_lines`, `body.triangle_edges`, `body.print_face`, `body.print_faces`, `body.visual_style`, `view.body_styles` | 6 | — | — |
| **Surfaces and meshes** | | | | |
| Surface midsurface, morph, rebuild, offset curve | `surface.midsurface`, `surface.midsurface_analyze`, `SurfaceMidsurface` (feature), `surface.morph`, `SurfaceMorph` (feature), `surface.rebuild`, `SurfaceRebuild` (feature), `surface.offset_curve` | 8 | — | — |
| Inset Surface, Surface From Net, Edit Face | `surface.inset`, `SurfaceInset` (feature), `surface.from_net`, `SurfaceFromNet` (feature), `surface.edit_face`, `EditFace` (feature) | 6 | — | — |
| Mesh reduce and section stack | `mesh.reduce`, `MeshReduce` (feature), `mesh.section_stack` | 3 | — | — |
| Convert to NURBS | `surface.convert_to_nurbs`, `SurfaceConvertToNurbs` (feature) | 2 | — | — |
| **Sketch** | | | | |
| More curve tools | `sketch.insert_airfoil`, `sketch.spun_profile` | 2 | — | — |
| Spline editing | `sketch.spline.control_knots` | 1 | — | — |
| Text in sketches | `sketch.glyphs`, `sketch.dimension_text` | 2 | — | — |
| Curves from 3D geometry | `sketch.isoparametric_curve` | 1 | — | — |
| Links to projected geometry | `sketch.link_visibility` | 1 | — | — |
| Editing and transforming sketch geometry | `sketch.drag_end`, `sketch.snap`, `sketch.line.segment_kind`, `sketch.snap.next`, `sketch.snap.previous` | 5 | — | — |
| Sketch colour and SVG export | `sketch.set_color`, `sketch.export_svg` | 2 | — | — |
| **History** | | | | |
| Roll back and play the timeline | `timeline.step_back`, `timeline.step_forward`, `timeline.play` | 3 | — | — |
| Timeline groups | `timeline.group`, `timeline.ungroup`, `timeline.rename_group` | 3 | — | — |
| Checkpoints, repeat | `edit.repeat` | 1 | — | — |
| **Components and assemblies** | | | | |
| Edit a component in place | `component.show_history`, `component.hide_history` | 2 | — | — |
| Restructure components | `BodyTransfer` (feature) | 1 | — | — |
| Component colours | `component.set_color`, `component.cycle_color`, `appearance.identification_color` | 3 | — | — |
| Occurrence on/off, name and BOM type | `occurrence.enable`, `occurrence.rename` | 2 | — | — |
| **Inspect** | | | | |
| Surface quality | `inspect.control_net_check`, `inspect.isocurve`, `inspect.zebra`, `inspect.environment_map` | 4 | — | — |
| Manufacturability | `inspect.machinability`, `inspect.overhang.report`, `inspect.undercuts` | 3 | — | — |
| Point queries and analysis | `inspect.analysis`, `inspect.terminals`, `inspect.value_at`, `inspect.check_body` | 4 | — | — |
| Measurements kept in the design | `measurement.add`, `measurement.edit`, `measurement.delete`, `measurement.list` | 4 | — | — |
| Contact between materials | `material.contact` | 1 | — | — |
| Model queries | `model.control_net` | 1 | — | — |
| **Selection, browser and view** | | | | |
| Browser | `browser.unisolate`, `browser.group`, `browser.ungroup`, `browser.rename_group`, `browser.move`, `browser.order`, `browser.expand_all`, `browser.collapse_all`, `browser.expand_visible`, `browser.swap_visibility`, `browser.toggle_bodies` | 11 | — | — |
| Canvases | `canvas.check_dimensions` | 1 | — | — |
| Camera | `view.spin`, `view.orbit_mode`, `view.pan_mode`, `view.zoom_mode`, `view.tool`, `view.tool.zoom`, `view.set_home`, `view.reset_home`, `view.navigator`, `view.set_compass` | 10 | — | — |
| Saved views | `view.rename`, `view.review` | 2 | — | — |
| Display | `view.graphics_preset`, `view.ambient_occlusion`, `view.ground_shadow`, `view.grid`, `view.plane_size`, `view.origin_axes_across_view`, `view.scale_bar`, `view.angle_readout`, `view.quick_measure` | 9 | — | — |
| Window layout | `view.browser`, `view.timeline`, `view.layout`, `view.history_layout`, `view.navigation_bar`, `view.ribbon_tabs_only`, `view.status_items`, `view.toolbar_reset_all` | 8 | — | — |
| **Files and documents** | | | | |
| Exports | `file.export_obj`, `file.export_view_dxf`, `file.export_parts` | 3 | — | — |
| Saving | `file.save_as`, `file.save_all` | 2 | — | — |
| Send to other apps | `file.apps`, `file.send_to_app` | 2 | — | — |
| Import cache | `file.import_cache_clear` | 1 | — | — |
| Open documents | `doc.open`, `doc.info` | 2 | — (`doc.recover`, `doc.recovery_list` and `doc.recovery_discard` ported 2026-12-30) | — |

## P3 — What the 95 shared operations leave out (2027-01-01)

`docs/plans/2027-01-01-shared-agent-operations.md` has the limits of each route in its table. The ones that are work to do:

- **Nothing in the app for most of them (M each, with the dialogs).** Agents reach all of them; a person has the wedge's dialog only.
  First in line: the palette's Centerline and Infinite (the line types exist, `src/ui/sketch/lineType.ts`), a Text tool, Rename on a
  feature and a body, copy and paste of sketch curves, the corner chamfer, Move to Component for sketches with `to_parts` and
  `keep_coordinates`, and one component or all into files of their own.
- **Centre lines and infinite lines are drawn like construction lines (S).** Upstream draws a centre line long and short dashed, and a
  dimension from a point to one reads as a diameter. Here it takes `d / 2`, or `sketch.toggle_diameter` afterwards.
- **A name an automatic one meets (S).** A feature without a name of its own is called by its kind and its place, and only the names
  given with `timeline.rename` are kept free (`featureNamesOf`, `src/ops/replay.ts`). A sketch named `Box1`, or the count starting anew
  in a part file (`component.extract`), can give two the same; a call by that name is refused and lists both step ids.
- **Faces of another imported file are taken by their number (M).** `timeline.paste` with `uses` puts a feature on another imported body
  by the names its faces had (`f1`, `f2`, …), which count them in one file, and warns. An amend of an import to another file finds the
  same face by its shape (`linkRebinds`, `src/ops/cadops.ts`); the copy could do the same.
- **Bodies changed by hand in a recipe for another design (S).** A step keeps to the bodies it had settled on (`decided`). In the
  design a recipe came from, other `targets`, `target`, `tools`, `bodies` or `body` are refused; elsewhere nothing tells that they were
  changed, and the step changes the body it was made for. To reproduce: export a cut of `A`, write `targets: ["B"]` into it and paste it
  with both bodies in another design.
- **An old recipe after its step's bodies were edited (S).** The other way round, `timeline.paste` refuses a recipe nobody changed when the
  step it came from has been given the same body by its new name since. To reproduce: export a cut with `targets: ["A"]`, rename `A` to `C`,
  set the cut's `targets` to `["C"]` with `timeline.edit` and paste the recipe here. Exporting again helps.
- **A cut put on a body through a step that only changed it (S).** In `uses`, a body goes by the step that made it. With a fillet of that body
  instead, a cut or a hole with `targets` is refused with "the body step … made is not in the design", which does not say what to name. To
  reproduce: export a cut of `A`, and in another design paste it with `uses` from `A`'s step to a fillet of the body there.
- **Groups of the timeline stay in a linked design when its link is broken (S).** `landLinkedHistory` (`src/ops/cadops.ts`) brings in the
  features' names, not their groups.
- **A recipe's step called like a value (S).** A step written by hand as `XY`, `new` or `top` is taken for it wherever that word stands
  (`mappedIds`, `src/ops/historyCopy.ts`), and the paste is refused.
- **Long texts are slow to extrude (M).** 12 letters take 0.8 s, 40 take 4 s and 85 take 30 s: the kernel joins one body after the other.
  Building separate profiles as one compound first should make it grow with the letters. Reproduce with `sketch.text` of 85 letters and
  `solid.extrude` of all its profiles.
- **Texts have one font (M).** Liberation Sans, upright or slanted: no bold, no other font, no text along a curve, no rounded corners
  (`sketch.text_corners` upstream), and its `⌀` is missing, so it is drawn as `?`. Arabic, Hebrew and Indic scripts are refused, as their
  letters need shaping. Text in a solidcraft file comes in as plain curves.
- **What was built from a sketch stays when the sketch moves to another component (M).** Upstream builds it again there. Here the body
  keeps its place and its own component, and what is made from the sketch afterwards belongs to the new one.
- **Bodies and construction geometry do not move between components that stand apart (M).** `component.move_features` refuses them;
  `keep_coordinates` and the faces a sketch lies on are for sketches alone.
- **The offset of a free-form curve is no chain (M):** `sketch.offset.break` has nothing to let go there.
- **Exports as upstream has them besides STL, 3MF, OBJ, GLB, STEP and DXF (M):** USD, 3DM, URDF, MJCF, SDF, SCAD and a 3MF with
  colours by tag. OBJ files carry no colours.

## P2 — Construction geometry: what the ports of 2026-12-22 and 2026-12-27 left

- **What:** all of upstream's `construct.*` commands are ported (`src/ops/constructplane.ts`, `src/ops/construct.ts`;
  solidcraft `0b976da3`): each plane, axis and point is one step that holds references, so it and what is made from it
  follow an edit. Refused by name, or not there yet:
  - **The commands that take an axis, a point or a plane upstream and do not here yet:** `canvas.*`, `component.mirror`,
    `sketch.project` of a plane, axis or point, sketch mirrors, trims, an extrude's and a revolve's To Object, and Measure.
    (`solid.revolve`, `surface.revolve`, `solid.pattern.circular` and `solid.mirror` take them since 2026-12-27. A move's
    `about` takes an edge or a face only, as upstream's does.)
  - **Faces by a world point** (`{face: [x, y, z]}`, `body`, `index`) and upstream's frozen pick (`fixed`, "Use fixed
    plane"): construction geometry names its face by step and role.
  - **Other components:** construction geometry is made from geometry of its own component (a sketch may use a plane of
    any). Upstream's `path` (which placement of a face), component origin planes, axes and points are refused with it.
  - **`axis.origin` as expressions:** numbers only.
  - **Paste New** (`component.paste_new`) brings no construction geometry from outside the copied component.
  - **In the dialogs:** Edit Feature cannot change how an axis, point or plane is made (upstream's Type row while
    editing, #30164): delete it and make another. Changing the Type of a new one starts its typed values afresh.
  - **In the view:** the distance arrow, the angle handle and the handle that slides along a path;
    `view.plane_size` (a plane's own size, dragged by its corners); Find in Browser and in Timeline. A face behind
    the plane a click takes is chosen in Select Other's list (2026-12-27).
  - **A sketch whose face is gone** is answered with another flat face, not with a plane, by a person and an agent alike;
    once it has a face, Redefine Sketch Plane puts it on a plane. A sketch on a plane takes either.
  - **Plane Through Axis And Point** can use a circular edge in either input. As the axis it gives the line through
    its centre normal to its plane. As the point it gives its centre, which must lie off the axis. If the centre is
    on the axis, the command refuses the edge as a point. Use Point Along Path to pick a point
    on the rim. Upstream takes the spot where the edge was picked, and `construct.plane` there builds from two edges
    that neither meet nor run side by side.
  - **The clicked point** a tangent plane touches is known only for a face picked while the dialog is open. For a face
    selected before, the plane touches where the command puts it by itself.
  - **What upstream also accepts, refused here:** `null` for a parameter that may be absent, `Top` or `xy` for an origin
    plane, `{axis: "z"}` in small letters, and `X`, `Y` or `Z` as the name of a construction axis.
  - **For agents:** `view.pick` answers a body's faces, edges and corners, never construction geometry, because its hit
    names a body. It is in `component.list`, the selection, a picture, and `view.fit` and `view.highlight` (`{plane: …}`,
    `{axis: …}`, `{construct_point: …}`).
- **Where a reference is still taken by its place** (`src/ops/standingEdge.ts` finds an edge by its former midpoint, and
  where others pass that point too, by the curve it had):
  - Two walls of a sheet that cross at the middles of both edges: the kernel tools of Extend, Untrim, Ruled Surface, Match,
    Blend and Patch, which get a point, can take either edge.
  - An edge a later step cut in two at its middle: an axis or a direction is the same from either half, and a path refuses
    it, but a projection, Extend and Ruled Surface take one half without saying so.
- **A body's edge projected through a named placement can jump at Finish Sketch without the warning** (older than this
  work; found 2026-12-27 in review). Sketch S, a box and an extrude of S in component A; `component.move_features` of the box
  and the extrude to component B; move A and B apart; Edit Sketch on S, project the box's edge with `path: [B]`, Finish
  Sketch. The move waits for S, so the box is read as it stood before it. Without `path` Finish Sketch warns
  (`staleOutlines` in `src/ops/replay.ts`); with it that check cannot read the edge again and says nothing.
  Nor does it warn where the body read before its move keeps a revolve of the sketch from building, and so the move fails:
  the two failed steps show, without the reason.
- **As upstream, though it can surprise:** a plane made on a body stays when the body is moved afterwards (`solid.move`,
  whose `carry` is not ported); and for Offset Plane and Plane at Angle a model edge's or
  cylinder's line runs in the direction whose largest component is positive, read again on every rebuild, so an edit that
  turns the body far enough makes a plane at an angle about it lean the other way.
- **Unlike upstream:** the other construction commands take a model edge the way NuoCAD's kernel runs it, which can be the
  opposite of upstream's. A point or a plane along a path of such edges can then stand at `1 - t`, and an axis or a plane's
  normal point the other way. `t` and `reverse` correct it.
- **Why:** a sketch at a distance or an angle follows its parent; these are the ways upstream has beyond that.
- **Effort:** human M / CC M. **Priority:** P2. **Depends on:** nothing.

## P2 — Agent views in the open app, and the MCP debug window (the plan)

- **What:** `docs/plans/2026-12-18-agent-views.md`, the spec of stage 6 of the agent-interface plan. In steps V0 to V6:
  the relay that lets an agent work in the user's open tab (`/mcp` on `nuocad-bridge`); an
  MCP debug window served by the bridge in a new browser tab, showing every call, reply and picture; the agent's own
  canvas (an offscreen view with its own camera, so the agent looks without moving the user's view, and moves it only
  to show its work); upstream's `screenshot` with labels
  for bodies, faces, edges and sketch entities; upstream's `view.*` commands, `selection.get` and `agent_cursor`;
  `view.highlight`; a headless software renderer (`src/view/`, beside `src/runtime/thumbnail.ts`); label tables as test oracles; a session
  in the debug window exported as a calls file for `tests/sessions/`; the sketch-plane picture of the plan-scans entry
  and `compare_picture`; Electron last.
- **Why:** An agent cannot see the design or know what the user has selected, and nobody can see what an agent was
  told.
- **Context:** Plan of 2026-12-18; the owner decided on 2026-12-19: the local bridge as the web edition's endpoint,
  the debug window in a new browser tab served by the bridge, the agent canvas. GATE-LOCAL-BRIDGE (design.md's check that a
  hosted HTTPS page can reach the loopback bridge in Chrome) passed on 2026-12-19 with both transports
  (`scripts/gates/local-bridge/README.md`); the owner took its fetch stream down
  and POST up over the WebSocket (design.md amended). V0 (the relay, Agent access) built the same day, V1 (the MCP
  debug window), V2 (pictures: the agent canvas and `screenshot`) and V3 (pointing: cameras, the selection,
  `view.pick`, `view.highlight`, face, edge and sketch labels, `userView`) on 2026-12-20. Left from V3: upstream's
  Named Views folder (the views themselves are design data since 2027-01-01, `view.save`) and `agent_cursor`. Left from V2: the debug window's agent canvas pane lacks the plan's label table beside
  the picture, the ring on a label when its table row is hovered, and Look from a typed camera or a session's camera
  copied. V4 (headless views: the software renderer, `screenshot` and `view` in `nuocad-mcp`,
  view reads in calls files, the debug window's Export as a calls file) on 2026-12-20 too, and V5 (`sketch.picture`,
  upstream's `inspect.silhouette` and `inspect.compare_picture`, the renderer parity test in a headless Chrome, the
  tab's pills at the software font's width, tags numbered by body and index) the same day. Left from V5: the sketch
  form of the compare (how far a sketch's curves lie from its canvas image's edges: the number an agent tracing a
  drawing corrects against), upstream's two JPEG-only compare tests (NuoCAD has no JPEG encoder to draw them), and the
  order labels are written in, which may differ between the renderers for entities of about one size and so decide
  differently which of two crowded labels gets room. V7 (long calls: `Running` past the wait, `pending`, `cancel`,
  `running`, `Busy`) the same day. Left from V7: `cancel` never answers `stopped` (the worker cannot drop a change it
  computes), and `running` has no `queued` (the relay does not see the tab's line). V8 (UI input: the `ui` tool's clicks,
  drags, keys, text and toolbar starts, behind the "Let the agent use the mouse and keyboard" preference; input steps
  in calls files, replayed in the browser lane) the same day. Left from V8: `ui.move`, `ui.scroll` and upstream's
  chord and lasso options (`ui.click` takes `hold`, and `ui.drag` draws a selection box, since 2026-12-27). V9 (the port range, `bridge-current.port`,
  `--mcp-setup` reading it, the tab's look for the bridge) the same day. Kept from agents on purpose (AGENTS.md's agent parity): the "Let the agent use the mouse and keyboard" checkbox, since an agent that could turn on its own input would undo the switch (the plan's "Who may send UI input", decided 2026-12-20); and Preferences › Compute's Use It for a bridge found on another port, since it sets the address of the very link an agent reaches the tab through: an agent in the tab never needs it, and one could only use it to point the user's tab at another bridge. V10 (headless to tab: the bridge's own headless
  runtime, `/mcp/status`, `nuocad-mcp`'s auto mode) the same day. Left from V10: the bridge's headless runtime has no
  file handlers, so `file` answers `Unavailable` there; `nuocad-mcp` with `--commands` or `--tools` never moves; a call
  already running in the tab when nuocad-bridge stops or restarts is not answered until the front's own timeout (about
  an hour: the bridge's SSE answer ends without an error the MCP SDK passes on), where it should answer `Unavailable` at
  once: close the tab upstream when its stream ends, or give calls that are not long calls a shorter timeout. Also
  left from V10's ship review: every session without a tab shares the bridge's one headless design (one agent's undo
  takes back another's step; the design is never reset), a design per session or a reset when none is pinned is the
  owner's call; headless CAD work runs on the bridge's event loop, so a long rebuild delays the tab's answers to other
  sessions (a worker thread); a session counts as having reached the tab when its call is sent, so a tab that lost its
  pairing leaves it answering `Unavailable` rather than working headless; after a move `nuocad-mcp` keeps the headless
  server's instructions.
- **V12 (asking the user, and events for what they do) built 2026-12-27**: the `user` tool and its card, the feed
  `nuocad://user/events`, and MCP Events in `nuocad-mcp`. Left: MCP Events over the bridge's HTTP address and the desktop
  app's, since the extension needs protocol revision 2026-07-28, which has no sessions, and the bridge keeps an agent's
  camera, pending calls and request to the user by session (those clients have the `user` tool and the resource); a run
  by hand with a live subscription in Claude Code (`CLAUDE_CODE_EXPERIMENTAL_MCP_EVENTS=1`, an interactive session).
- **V11 (the live 3D view in the chat, an MCP App) built 2026-12-23**: `show_design`, the page's own tool `design_scene`
  and the page (`src/mcp/app/viewer/`), `view.highlight` shown there with or without a tab, the user's clicks sent to
  the model. Run by hand in T3 Code with Claude Code 2.1.354 the same day. Left: the plan's open decisions (editing from
  the view: parameter sliders and Undo; one viewer with `DesignViewer` of `nuocad/viewer`, once PR #89 and it are in
  `main`); every change sends every mesh again, and past 9 million characters the largest bodies and sketches are left
  out (Claude Code 2.1.354 gives a view no answer past 10,485,760; the ten bodies of `components.nuocad` are 0.1
  million): send only the meshes the view does not hold, in parts, when large designs feel slow or miss a body; "Changes
  lost: revision N was not saved" can be wrong after a gap in the view's polls (hidden, or idle), in which a file took
  that revision, and is missing when a file with as many revisions or more is opened over unsaved work: for both, the
  server would have to say, with a design it opened, what that replaced and whether it was saved; and the plugin's
  skills do not name `show_design` yet, since the plugin starts the last release, which lacks it: add it with the next.
- **Refs a command refuses (found 2026-12-23 in V11's review)**: `selection.get`, `view.pick` and a screenshot's labels
  give a face's ref with its role and its number both (`{step, index, role}`, `src/runtime/runtime.ts` `faceRefs`), and
  `sketch.create` and the other commands take one of the two (`src/ops/sketchplane.ts` `parseFaceRef`), so an agent that
  passes the ref on as it stands is refused and has to drop the number. The live 3D view (`src/mcp/app/scene.ts`
  `commandRef`), `user.ask` and the user event feed (`src/ui/agent/selection.ts` `forCommands`) already give the role
  alone: do the same in the three, and in the refs that recorded calls expect (`tests/calls-export.test.ts`). Nor do the
  three say which place of a component was meant, one that stands in several: the ref is the same in each, and a command
  given no `path` takes the first. The live 3D view gives the `path` beside the ref (`Picked.path`). And they give a
  sketch's curve as `{sketch, id}`, where a projection, a sweep's path and a revolve's axis take `{sketch, curve}`
  (`src/ops/projectedGeometry.ts` `parseLinkRef`), as the live 3D view gives it.
- **A name that one step gave on two bodies finds the first (found 2026-12-24 in V11's review)**: a cut through two
  bodies names its walls alike on both, and so does a move of a plate together with the pin that cut its hole. A command
  takes `{step, role}` for the first body that has it (`src/ops/replay.ts` `partOf`), without a word, and turns a face's
  number into its role first, so `{step, index}` is no way out. The live 3D view says of the other body's that no
  command can name it yet (`SceneName.shared`), and `user.ask` and the user event feed give `ref: null` (`forCommands`);
  `selection.get`, `view.pick` and the labels give the ref all the same. A
  ref that says which body it means would settle it (the maker, as `heldRefs` in `src/view/refs.ts` holds it); look at
  upstream's entity refs first.
- **A replay started while a refused Done is tried closes the agent's request (found 2026-12-27 in V12's review)**: with a
  card open that asks for a parameter, type a value the design refuses, press Done, and start a replay before the refusal
  shows. `follow` (`src/ui/agent/ask.ts`) then reads the replay's design, finds no such parameter, and closes the card.
  Nothing in the design is lost, and the agent is told that the request closed. `follow` should skip the reading while a
  replay plays, since the end of a replay runs it again; `land` has the same gap.
- **3D curves of a component that was moved are drawn where it was made (found 2026-12-24 in V11's review)**: the
  snapshot moves a sketch's frame to where its component stands (`src/runtime/runtime.ts` `placedInComponent`), but not
  its 3D curves (`SketchView.wires`), which the app draws as they come: move a component by 50 mm, draw a 3D line in it,
  and a pipe along the line stands 50 mm beside it. The live 3D view moves them itself (`src/view/scenePayload.ts`): do
  it in the snapshot, with the app's picks and drags of them, and take that out. Look at upstream's `sketch_lines`
  first. Pictures without the app leave 3D curves out.
- **The box of a design is not that of what is drawn (found 2026-12-23 in V11's review)**: `sceneBounds`
  (`src/view/scene.ts`) takes a circle by its centre, so the app's Fit and an agent's screenshot of a design that is one
  large circle frame its centre. And it takes a body where it was built (`measures.bbox`), so they frame a component
  that was moved, and `view.fit` a body of it, at the place it left. The live 3D view measures the meshes and curves it
  draws (`src/view/scenePayload.ts` `drawnBounds`); look at upstream's `view_bounds` first.
- **Three findings of V11's last review (2026-12-24), left open:** they need rare designs or a slow app.
  - **A corner of a lone face changes its name when its sketch plane is turned.** The kernel gives the corners of a
    surface of one face one role and numbers them by position, x first (`top`, `top#2`, …; `corners_by_face` in
    `kernel/ops/src/names.rs`). To see it: a rectangle from (0, 0) to (40, 30) on a sketch plane with the axes of the XY
    plane, extruded 25 mm, `surface.offset` of its top by 3 mm, then amend the sketch's plane to one turned by 0.01
    radians: `top#2` goes from (0, 30, 28) to (0, 0, 28). A pick and a highlight of it in the live 3D view, and the
    highlight in the app, go to the other corner; so does a `sketch.project` of it that is already in the design,
    without a word. To move, resize or thicken the plate changes nothing. Name such corners by the edges that meet
    there; look at upstream's names first.
  - **A click picks an edge or a corner under a cover thinner than 0.02 mm.** The look for a cover (`covered` in
    `src/mcp/app/viewer/view3d.ts`) ends 0.02 mm before the edge, as a body's mesh is up to 0.01 mm off its edges. To
    see it: a 0.01 mm plate on a smaller block, seen from above; a click where the block's edge is picks that edge, and
    ⌥ picks the plate. The tolerance can't be left out for another body's cover: an edge where two bodies meet flush
    would then count as covered by the neighbour.
  - **The view may not frame a body that `show_design` was asked to frame** when the app shows the change that made it
    only after the view drew its first scene: that scene takes the request (`apply` in `src/mcp/app/viewer/main.ts`),
    and the body may stand outside the picture until the user presses Fit. The call itself waits 3 seconds for the app,
    so it takes a design that builds longer, or a client that draws the view while the call still runs. Keep the request
    until the revision the reply names is shown, or the user turns the view.
- **V6 (Electron) built 2026-12-20** as the electron-edition plan's EL6 (PR #83): the bridge's relay in Electron's
  main process (`src/electron/agentServer.ts`: `/mcp`, `/mcp/status` and `/debug` on loopback, the bridge's client
  credential and port file), and the window linked over preload IPC (`src/ui/agent/windowLink.ts`), answering through
  the same code as the tab (`src/ui/agent/answerer.ts`, `src/mcp/dispatch.ts`). The relay takes either link as a port
  (`link`), and every request it forwards has an upper bound (`maxCallMs`), which closed the review item below on a
  tab answer that never comes.
- **Left from the V5–V10 final review (2026-12-20, PR #69), none blocking:**
  - ~~A tab answer the relay never gets leaves its call pending for good~~ — fixed with V6 (EL6, 2026-12-20): an
    answer refused for its size goes back as a short error for the same request (`src/ui/agent/answerer.ts`), and
    every forwarded request settles `Unavailable`, side effects unknown, past `maxCallMs` (a batch's hour and 15
    minutes); `tests/bridge-long-calls.test.ts` holds both.
  - `sketch.picture` loops forever on a region a picometre wide far from the origin (the grid's `k++` stops moving
    past 2^53): refuse a side below `MIN_LENGTH_MM`, or cap the loop at the region's width over the step.
  - ~~A port file a crashed bridge left behind makes `nuocad-mcp` send the bridge's client credential to whatever
    listens on that port now~~ — fixed 2026-12-24: `tabLinked` (`src/mcp/auto.ts`) asks `/v1/health`, which takes no
    token, who listens there first. The agent plugin has it since it installs `v0.11.1` (2026-12-25). Left, and named in
    `plugins/nuocad/PRIVACY.md`: a session already working in the tab when
    the bridge crashes sends its next request, credential included, to a program that took the port since; and a
    program that answers as `nuocad-bridge` still gets it (local programs only, both).
  - `patchCapture` (`src/ui/agent/input.ts`) swallows pointer-capture errors for the whole page from the link's
    start, the user's own gestures too and with input off: patch only while an input is sent.
  - The tab looks for a bridge on another port once per address: a bridge started later on another port is never
    offered until a reload. Look again on a later `unreachable`, throttled.
  - `inputAllowed` (who may send `ui` input) is tested only in the browser lane, which skips without Chrome; a
    node-lane test of both settings would hold it everywhere. `findChrome` returns null when `NUOCAD_CHROME` names a
    file that does not exist, so the browser lane skips quietly where someone asked for it: fail there instead.
- **Left from the V0–V4 ship review (2026-12-20), none blocking:**
  - The tap caps pictures (64 MB) but keeps every other reply and argument of the last 500 calls whole: a few-MB
    reply read again and again (the design log, an export) can hold gigabytes. Count replies against a byte budget and
    drop the oldest, as pictures are.
  - A tab refused the link ("taken") never tries again: when the holding tab closes, the others stay taken until the
    user clicks Take Over. Retry on a back-off without takeover, or have the bridge tell waiting tabs.
  - The debug window's agent-view refresh on each `changed` event makes four calls through the tab, which the chip
    shows as the agent's; mark the debug window's requests so the tab does not report them.
  - An agent session evicted past the 64-session cap loses a call it has running; `/debug/session` reads an
    oversized body to its end before refusing it; the relay answers 413 to a tab answer that is not JSON.
- **Added 2026-12-20** (the owner, after comparing upstream's `--control PORT` channel): V7 `pending` and `cancel`
  for long calls, V8 UI input for tests and debugging, V9 a port discovery file, V10 the move from a headless
  `nuocad-mcp` session to the live tab while no design work happened; MCP stays the whole way down, Electron too.
- **Effort:** V0 to V5 human ~8 weeks / CC ~7.5 days, per the plan's table; V7 to V10 another ~3.5 weeks / ~3 days. **Priority:** P2. **Depends on:** stage 4
  (built).

## P1 — Upstream's shell redesign (#2016), with its icons and palette

- **Decided (owner, 2026-12-07): follow it, now,** at the current pin, before the UI's other open work. The plan is `docs/plans/2026-12-07-shell-redesign.md`.
- **Stage 1 landed 2026-12-07 (assets and tokens):** `scripts/gen-ui-assets.ts` reads `crates/look/icons/design` and `crates/color/inputs/palette.toml` at `54dafd85`; `scripts/gen-theme-tokens.ts` generates the 271 tokens' light and dark values (269 taken) for `theme.ts`; IBM Plex replaces Ubuntu Light; the command list holds the 493-id scope, with Project, Intersect and Include 3D Geometry kept in SKETCH › CREATE until stage 2. **Icons and upstream's brand licence:** since 2026-11-10 most masters are under `LICENSE-BRAND`, whose §3a needs the maintainers' written permission to use them in another program, so the script vendors only masters published under MIT OR Apache-2.0 (60 from the pin, 375 as they were before the licence) and leaves out 125 (`src/ui/assets/icons/SOURCE.md` lists them). **Owner decision (2026-12-07): draw NuoCAD's own** for the 13 masters in-scope commands use (`src/ui/assets/icons-nuocad`), so every command works now; the drawings still need a visual review (below). A master that comes into scope later and is not vendored needs a NuoCAD drawing too (`tests/ui.test.ts` fails until it has one).
- **Review NuoCAD's own icons (P2, owner):** the 22 drawings in `src/ui/assets/icons-nuocad` (five added at the `0d753a90` pin: Group, Overhang, Midsurface, Wedge, Review; two at `b01cd951`: Offset Curve in a Face, Living Hinge; plus Favorite Look on 2026-12-20) (README there lists the commands) were drawn quickly, so that no in-scope command shows the placeholder. They are not final. Look at them in the toolbar in light and dark and at 26 px and 16 px, then redraw what reads badly: the Dome and Dogbone figures and the Pierce plane are the weakest. A redrawn one replaces the file of the same name. Nothing else changes.
- **What:** Between `e9b1a077` and `e9490093` upstream replaced the shell NuoCAD ported (17 commits: a0c1a672, c2e3bdfe, 845edeba, 837dbe66, 1122cd44, 7026248e, dad56187, a5e0fe3e, f2eaead5, 57aad71b, a3e2fe25, d45fcce7, 41f5957d, 6c9ddc25, 6f521991, 6decbf40, c78095cc). What it changed:
  - **Tabs:** MODEL, SURFACE, ASSEMBLE, INSERT, INSPECT, MANAGE, VIEW, plus SKETCH and SHEET METAL. The SKETCH panels become CREATE, MODIFY, PATTERN, CONSTRAIN (a 3-column gallery), REFERENCE, CONFIGURE and FINISH SKETCH. The layout comes from `workspace.rs SECTIONS`, not the registry.
  - **Layout:** floating cards (gap 7, radius 8) and 26 px browser rows. The command line is removed, and the S box becomes a command search anchored to the ribbon.
  - **Overlays:** the rubber band is drawn in `sketch_accent`, the status chip becomes a toast, and the compass changes.
  - **Fonts and tokens:** IBM Plex fonts and new tokens.
  - **Icons:** new masters and colours, including a near-black dark ink (#1f2021) and new sketch, constraint, construction, surface and mesh accents.
  - **Since `e9490093` (the `f79cbc21` pin):** a restyled vertical history sidebar (63f210b4, #2028), a compact workspace layout with `view.layout` and `view.history_layout` (4b23bb3a, #2029), the home page redesigned as the File view (f79cbc21, #2027) and 14 more official themes (e23a5bf2).
- **Why:** The UI port follows upstream's layout; the redesign also moves where each command lives. Since 2026-12-21 the styling, typography and theming parts follow `docs/plans/2026-12-21-t3-ui-stack-and-themes.md` (decision 1) instead; the layout, ribbon and icons still follow upstream. Until stage 2 NuoCAD keeps the SOLID and SKETCH ribbon of `e9b1a077`, with the buttons each panel promotes taken from upstream's `SECTIONS` (Cancel Sketch beside Finish Sketch).
- **Context:** The UI triages of the pin moves (CHANGELOG "pin moved to e9490093" and "UI changes ported from f79cbc21") list the values. On a pin move re-run `bun scripts/gen-ui-assets.ts --repo ~/Projects/solidcraft` and `bun scripts/gen-theme-tokens.ts --repo ~/Projects/solidcraft`. UI changes still waiting or newly unblocked: clicking a dimension inserts its name (expressions, 76b17f26; expressions landed in P1, 2026-12-20), editing a sketch rolls the marker forward (`timeline.roll_to`, 83790139), and the fillet's tangent chain (e37a8fa6).
- **Effort:** human L / CC M (2026-11 estimate, before the 5,148 UI commits to `54dafd85`). **Priority:** P1. **Depends on:** nothing; decided 2026-12-07.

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
  - **Auto-projection on a face sketch, the rest** (`project_edges` and the preference landed 2026-12-22): an outline with
    ellipses or splines is left out with a warning, as Project refuses it (above); the preference is the app's, so an
    agent sends `project_edges` with each `sketch.create` (`sketch.auto_project` keeps upstream's session choice, and
    NuoCAD's core has no session preferences); "Project references as construction" (`project_construction`) is not
    ported. A projection can be `frozen` (Redefine Sketch Plane freezes a face's outline), but `sketch.freeze_link`,
    and a mark on frozen curves in the sketch are not ported: an agent amends the step's `frozen` or retracts the step that
    froze it (`sketch.references` names it), and a person has Break Link.
  - **Older upstream change that waited for this port:** projected curves pickable for Measure (0b91ff8a, #4337, with
    Measure between items). Picked regions expanding across projected references (16286249, #5302) landed 2026-11-19.
  - ~~**Waiting for other units:** a sketch on a plane turned about a model edge follows the edge (e12fc1af4, #17811)~~:
    landed 2026-12-22 with `construct.plane.at_angle` (`src/ops/constructplane.ts`, `tests/construct-plane.test.ts`).
    Coincident to a model edge's midpoint (3bab870ae, #17976) also landed 2026-12-22.
- **Why:** Reference geometry is how a sketch builds on a body; each gap shows where a design breaks or refuses.
- **Effort:** human M / CC M in all. **Priority:** P2. **Depends on:** as named per item.

## P2 — Upstream changes found at 2741cd9a, not ported yet

- **What:** The `2741cd9a` triage (CHANGELOG "pin moved to 2741cd9a" and "UI changes ported from 2741cd9a") ported what changed in the commands and UI NuoCAD has. These remain, each for when it is next in line or the feature it waits for lands:
  - **Upstream behaviour NuoCAD's sketch tools lack (found by the 2026-10-25 review, older than this pin):** none left open. Landed 2026-11-18: the loose-end markers on the open sketch (package 6); (package 7) the Dimension tool's live dimension, the cursor ring and coordinates for every sketch tool and with no tool, one Dimension value widget.
  - **Small UI ports of what NuoCAD has:** none left open. All five landed 2026-11-21 with the sketcher UI package (#28; CHANGELOG "Views and dialogs"): Ctrl/Cmd+1…7 turn the view to Front … Isometric (8cbde001, #5058; Chrome keeps Cmd+1…8 for its tabs, so on a Mac Ctrl+1…7 is the one that reaches the app), a trackpad swipe pans and Shift+swipe orbits while wheel notches and pinch zoom (be873036 #4834, 04dc68d9 #3446), a "select…"/"pick…" refusal shown as a hint (eef9a688, #6101), tooltip help for Combine, Loft, Mirror, both patterns and Sweep (f11ad0ce, #4592) and the palette's Finish Sketch across its footer inset (2c9d0a28, #5387); this entry was found stale on 2026-11-22 and each checked in the running app and `tests/sketcher-ui.test.ts`. Landed 2026-11-18 (package 7): the Dimension tool's click on a dimension's text, a line's midpoint selected without a tool (its context-menu half waits for constraint entries in the sketch menu), Create Sketch first in the empty-space menu, Esc ending a nav-bar mode.
  - **With the sketcher's next units ("Continue the UI port" (1)):** a live drag frame that stops once its solves have done their share (43f21e8f, #6330): NuoCAD previews every frame from the committed sketch with the same `sketch.drag` call it commits, so a preview-only budget needs a `live` flag on `sketch.drag` that the release leaves out (measured: 225 ms a frame on a 52-curve sketch whose dragged point its constraints hold); tool variants: the Create menu's family icons (98699977, #5244) with the shell redesign, a pinned tool leaving the main tool alone (d366b892, #4023) with tool families that remember their variant (9a7a75788, #4308), a tool's shortcut pressed again cycling its creation modes (5ca7c2fb, #2459) with Preferences (upstream made it a preference, off by default); Symmetry centring a line between two fixed lines and sliding a dimensioned shape onto its axis (52e496d0 #1796, a5f9ff45 #4030; done 2026-11-18, package 5: the solver retries a stalled DogLeg as FreeCAD does, and the tool takes the only construction line as the symmetry line); Offset of free-form curves keeping its source lines free (37b7b0bd, 3acb8196) moved to "Offset: what is not ported yet" below. Done: sketch fillet and chamfer at an offset's corners (46f80b76, #2874) landed with Offset on 2026-11-18, releasing the copy as upstream's later #8903 does. Landed 2026-11-18 (package 7): the tangent line's far end kept still in a drag (a2ae3ffb), the linkage's corner and bottom side (60efbe39), the Line tool's diameter snap with its tangent, parallel, perpendicular and extension snaps (43fa2545); the 2-point circle's typed diameter (d18cc0df) was already in.
  - **With features not ported yet:** the extrude dialog's automatic operation decided where the extrude starts (2e3f27f0, #467), manually picked target planes (28fe5fdb, #4974), a face, vertex or parallel plane off the profile switching to To Object (1ed394f8, #2855), a face under a picked profile extruded too (ae7176cc, #3926) and press-and-pull extrude (cf1b0d67, #4767), all with join/cut and To/From Object; picked regions expanding across projected references (16286249, #5302) landed 2026-11-19 with `sketch.project`; Measure between items: faces and edges by point (2fd7b6f0, #4099), obtuse corner angles (eec6da06, #4625), projected and intersection curves pickable (0b91ff8a, #4337) and a copy button by the distance (2cab9dc1, #4442); fillet picks on several bodies (bba19536, #6378); `sketch.create`'s `frame` (ab03aa5b, #6000) with components; Look At's tooltip naming Ctrl+8 (26c9d1c4, #2476) with `view.normal_to`; orbit about the cursor over empty space (ee3d4121, #2616) with its preference; the running tool's icon beside the pointer and reference geometry seen through bodies (b671265f #4869, b79c03d2 #2697) with the View settings; ~~`#name = value` and a leading `=` in expressions (f7b08ab8 #2371, a9c3c8bb #4681)~~ (ported 2026-12-20 in `src/ops/expr.ts`).
- **Why:** The ledger tracks commands only; UI commits, and changes that wait for a feature, are easy to lose between pin moves.
- **Context:** The sync at the next pin lists what moved since `2741cd9a`; upstream changes to `not_started` units are read when those units are ported, so they are not listed here.
- **Effort:** rides on the units named. **Priority:** P2. **Depends on:** the units named.

## P2 — Offset: what is not ported yet

- **What:** `sketch.offset` (2026-11-18, solidcraft `578451de`) covers lines, arcs, circles and rounded convex outlines, and what Trim, Fillet, Chamfer, Extend, Break, Delete, Move and Drag do with a copy. Not yet: offsets of free-form curves (`crates/sketch/src/freeform_offset.rs`, with 37b7b0bd and 3acb8196: the source lines stay free), refused for now though the sketch has splines and ellipses since #21; `instances` (offsets stacked one behind another) and `sketch.offset.break` (Break Offset Association, upstream's right-click item on a copy), both waiting for the owner's scope decision; `param`/`param2`, with parameters; the `offset_released` field of the Trim, Fillet and Chamfer replies.
- **Why:** Upstream offsets every curve kind; the refusals say what is missing.
- **Context:** `src/sketch/offset.ts` refuses a curve that is not a line, arc or circle with a typed error, so a spline added to the model is refused rather than offset wrongly.
- **Effort:** human M / CC M for free-form offsets. **Priority:** P2. **Depends on:** nothing (`sketch.spline.*` and `sketch.ellipse` landed with #21).

## P2 — Sketch-tool UI commits triaged at 578451de, not ported yet

- **What:** The 212 upstream commits from `ui.baseline` `2741cd9a8b0b` to `578451de9388` that touch the sketch tools (`tools.rs`, `dim_view*`, `drag_snap.rs`, `tool_modifiers.rs`, `snap_wake.rs`, `sketch_*`) were triaged on 2026-11-18 (package 7; the rest of the UI since `2741cd9a` is still untriaged and `ui.baseline` did not move). The CHANGELOG entry "Sketch tools as upstream's, from 578451de" lists what was ported. These remain:
  - **Found by the 2026-11-18 QA pass (minor):** a tool's shortcut letters go into a focused value box once a shape is started (upstream's boxes take parameter names, so this may stay); editing a placed dimension has no live redraw before Enter (only a new one has); after a value edit the text can land on its own extension line; X with a line midpoint selected switches the drawing mode, as upstream's does (a midpoint is no curve); the readout can cover a glyph or the nav bar, and the fillet box covers half the readout; after a wheel zoom the readout and a glyph's label keep their old place until the pointer moves; dimension text stays full size on a sketch zoomed far out, where the glyphs hide.
  - **Unblocked, package 5's core inputs landed 2026-11-21 (#23); ported 2026-11-22:** the snap onto the crossing of two curves, "X", sent as `x:<a>+<b>:x,y` (43565cd33, #4967; 53941c82e, #15387); the Centre Point Arc following the cursor round either way, with `clockwise` on `sketch.arc.center_point` (a95f30f18, #6645). Landed with package 5 (#23): Tangent from a line's end point (6a1fe7468's second half, #12092: the Tangent tool picks end points, which the core now takes).
  - **With Preferences (each off by default upstream, or a setting NuoCAD would need):** ported 2026-11-22 with the Preferences window (#35, CHANGELOG "Preferences that persist"): Shift drawing a Two-Point or Center Rectangle as a square with an Equal (502f725f9, #18146; the Equal is its own undo step here, upstream folds it into the rectangle's), angle labels with Angle decimals (9c891e89e), dimension text size and colour (c1500382e), the quick double Esc preference (6f5894683), the first dimension scaling off (3bcd93e2c), model keys kept out of sketches (6be5be7f0), the view turned for Extrude and back and a sketch's open and exit views (f0d47e1d2, 8ac4c0360, 94b399e98, 436ee9509; Edit Sketch turns to face the sketch too), Preferences above the value boxes (18b00a419), hiding glyphs zoomed out as a setting with upstream's span rule (8f67c7fb9). Left, each M or more even with Preferences: the line tool's tangent arc on a held key (8f259d5b8, a new tool mode); aligning with other points while drawing (791abbd9b, new inference); press-and-drag drawing one line (a4274f9b5, a drag gesture in the Line tool); dimensions as drawn (3a951bc8c, auto-dimensioning every shape); the Dimension value window (7bd66b7c0, a new widget with step arrows); the OK/Cancel corner of the view (4a0d51972, a viewport overlay for every dialog); viewport theme (ab80a410a, light view in a dark window: theme split in `theme.ts`); origin plane names (83ac98ac7, names across browser, dialogs and commands); a tool's shortcut cycling its creation modes (5ca7c2fb, waits for tool families, "With features NuoCAD has not ported"). The settings these need are added to `src/ui/prefs.ts` `FIELDS` and a page row in `src/ui/dialogs/prefsPages.ts`.
  - **Triaged again on 2026-11-22, their features landed 2026-11-21:**
    - **Ported 2026-11-22:** 80fb02f0b (the Ellipse tool's radius boxes), b5d931ff4 (Trim keeps a released offset's
      distance), 12cf0b295 in part (a Project click on nothing says so), 07fa5e4f1 (Project's line type), 3bab870ae,
      184d4720b, d7252f224 (model edges as constraint and dimension operands, the core and the browser's axes).
    - **Already in NuoCAD, in full or in effect:** 21a1269d5 and a137f2d45 (`offset.ts` `releaseForTrim`), 2e6e05bc9
      (the overlay draws the previewed sketch), 9e3cf05c4 and 2a410c2d7 (`reference.ts`, `Viewport.tsx`), 89fb5afb5,
      af9cc69b9 and 10124c8cc (the Redefine dialog), bf14bf367 (the Sketch Report window), the ellipse half of 491687d4c
      and the axes of 4d738cd21.
    - **Not ported, M or more:** 7e0e63504 (a spline's tangent handles at every fit point: new commands and a model
      field); 4d738cd21's D measuring the major or the minor half-axis as the text is pulled, with a double-click
      taking an ellipse and its axes; 12cf0b295's click inside a hole projecting its rim (a ray-against-hole query on
      the kernel); 5bbfa5ea6 with the pattern rows in the browser it needs (`sketch_pattern_tree.rs`, about 100 lines);
      a chain double-click for the Project tool (from ba45ae821, reusing `curveChain`).
    - **Waiting for something NuoCAD lacks:** c58781c7c and 491687d4c's spline half (Trim and On for splines), 2014e60ae
      (offset `instances`, the scope decision), 1720c5684 (the canvas drag arrows), 878339cac (parameters), ba45ae821's box select (a Project dialog; box selection landed 2026-12-27), 718d5a438
      (an Intersection Curve dialog; the command landed 2027-01-01), 162b3cd4e's Project half (a Project dialog).
  - **With features NuoCAD has not ported:** conics and equation curves (a7048f41a, 5bb3b6717); the Text tool (4eaa0adb8, 420785b51, 2e22ff803, 634f0a230; `sketch.text` is there for agents since 2027-01-01); the construction-line toolkit and its X-lines (81cbcef31, 682b547d9, ba341ccd7, 94663f8db, b557f22f9, e0c1b8adb; for agents since 2027-01-01); Centerline and Infinite in the palette's Line Type (`sketch.line_type` is there for agents; f87b657c8 keeps the dimension box focused after a line type click); the sketch Transform box (6848c7842, 7b31c0567, 5e4c52a7c); Divide Curve (a2218e8a8); 3D sketches (07b81af7c, 35601da3f, aee57875f, 2863b8057); sketch axes as references (15bf23036, b41c817b1, 1939adba6, abeb232f1, afe7dcd4e; unblocked, the link model landed with #27); snap points (0d7a0c621, 3abae284a, e68c50a21, 2fc2b6eae); a point placed on a midpoint guide held lined up with that midpoint (226a074cf), and the snap onto two guides' meeting (313d2bdb4's sketch_recent_snap, off by default upstream), with Preferences; the two-tangent circle's tool (2cc6615c2; `sketch.circle.tangent` is there for agents); parameters and expressions (236c240ab, f595f38e1, c8c5c882d); design units (9d45fa6b3); the quick menu (4d92af667); tool families that remember their variant (9a7a75788); the tool's icon at the cursor (5dd881028); the docking system and the shell redesign (a30b34707, 90d9c6488, 9c7936498, 58ed90874, d8bf4c9be, 2434640f0, 8e53d5050, 67d505179, 5a477b777); per-sketch view tabs (2790650c2, #18295: cancelling a new sketch closes its view); components, assemblies and joints (31213045a, 280783a7e, 8af20b5e2, dfa9afd39, 2e3448f34); canvases and decals (18ee82f77, 3b3f406c6, 556b1aec6, c688054db, 59faca385); section view (2cc7b6664, f504c8221); construct (e063a7778).
  - **Engine changes found among them, for their command rows:** Move letting go of constraints to fixed geometry with `released` (32528d4dc; M, it needs a check of which constraints still hold), not ported; the drag's reported grab point (1cf7ae8e5) holds in effect, NuoCAD reporting the grabbed entity's own point; the dimension's orientation inputs ported 2026-11-22 (`orientation`, `offset`, `distance_x`, `distance_y`), while its auto orientation from where the text is pulled (278ab40a0, 2841210fb) is `autoOrientation` in `sketchops.ts`. Landed with package 5 (#23): a negative distance dimension (f35909ecb), Concentric with a point and Coincident with `{midpoint}` (24b91bd45, b99d4ddde), point-or-circle to circle dimensions (157c0d68d).
- **Why:** The UI moves on its own clock; changes that wait for a feature are easy to lose.
- **Effort:** human M / CC M for the "to port" list; the rest rides on the features named. **Priority:** P2. **Depends on:** nothing for the "to port" list.

## P2 — Upstream changes found at 22aa00d0, not ported yet

- **What:** The `22aa00d0` triage (CHANGELOG "pin moved to 22aa00d0") ported the first-dimension pivot (#11043, #11438) and the line's connect-distance refusal (#11595), and recorded a decision for every other change to a ported unit in its ledger row. These remain:
  - **The workshop-plate slice:** seven new analytic oracle cases (84–88, 94, 95) for holes, chamfer, delete and parameter edits; planned in `docs/plans/2026-11-14-workshop-plate-slice.md`.
  - **Done 2026-11-18 (package 5), wider inputs to ported sketch commands:** Concentric with a circle and a point (24b91bd45, #10487); Tangent from a line's or arc's end point (bfee9bcc1, #13356); Coincident with `{midpoint: line}` (b99d4ddde, #10311; the tool takes a Shift-clicked middle; a midpoint selected without a tool, which package 7 ported, it does not take yet: "Sketch packages: what the parallel merges left"); a point at the crossing of two curves, `"x:<a>+<b>:x,y"` (53941c82e #15387, #4967; the intersection snap that sends it is not ported: "Sketch packages: what the parallel merges left"); Dimension between a point, a line or a circle and a circle (#4064, #1803) and an arc's length from an end point (#754); a clockwise centre-point arc (`clockwise`, #6645). See CHANGELOG "constraints, dimensions and what the solver reports".
  - **Fillet picks:** a tangent join beside the pick is not a second edge (20c15af4e, #12215), and one 2° angle decides a tangent chain (e988252c1, #15445). OCCT decides chains with its own tolerance; compare when the fillet dialog takes chains.
  - **Done 2026-11-18 (package 5), first-dimension scaling:** dimension text positions scale about the pivot too.
  - ~~**The UI triage for this pin is not done:**~~ Done later at `0d753a90` (`docs/plans/2026-12-13-ui-port-backlog.md`; `ui.baseline` is now `ca999a7d`).
  - **New in-scope ids:** `construct.axis`, `construct.plane`, `construct.plane.axis_point`, `construct.point` (the `construct.` prefix): ported 2026-12-27.
  - **Done 2026-11-16 (#8): the sync tool's report was noisy.** Ported units are now grouped per source file (one entry for the 22 sketch commands), and params keys follow the `key?:` / clause-start `key:` grammar (143 type-level changes at 0.42 became 118 real ones). Filtering a file's commits by the command's spec or `fn` lines was not done.
- **Why:** The ledger tracks command contracts; behaviour inside them, UI commits and new test data are easy to lose between pin moves.
- **Context:** Upstream replaced its kernel (truck) with solidcore, its Rust port of NVIDIA's SMLib (Apache-2.0), between the pins; NuoCAD is unaffected (OCCT), and solidcore's face splitting (one cylindrical face per through-hole) is closer to OCCT's than truck's was. `17-loft`'s expected value moved from FreeCAD's 35125.50 mm³ to an analytic ruled loft of 35080.73 mm³: when `solid.loft` is ported, check which ruling OCCT's loft makes before choosing the tolerance.
- **Effort:** human M / CC S per bullet, except the slice (its own plan) and the UI triage (human M / CC M). **Priority:** P2. **Depends on:** nothing.

## P2 — Upstream changes found at 122f1135, not ported yet

- **What:** The `122f1135` triage (CHANGELOG "pin moved to 122f1135") recorded a decision for every change to a ported unit. These remain:
  - **Done 2026-11-18 (package 5), negative distance dimensions (f35909ecb, #17503):** the flip is recorded in the step's decision (`flip`) and holds on replay; an amend of the value sets or clears it.
  - ~~**The UI triage for this pin is not done:**~~ Done later at `0d753a90` (`docs/plans/2026-12-13-ui-port-backlog.md`; `ui.baseline` is now `ca999a7d`).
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
    fixed; the one difference left, what moves least, went with PlaneGCS on 2026-12-28).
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
  when each is ported: `doc.open` (`reader?`), `file.insert_step` (`reader?`, `rigid_members?`; `flatten` landed 2026-12-20),
  `inspect.section` (all of them landed with it 2026-12-27), `view.save` (`up?`); reworded docs of
  `model.faces`.
- ~~**The UI triage for this pin is not done:**~~ Done later at `0d753a90` (`docs/plans/2026-12-13-ui-port-backlog.md`;
  `ui.baseline` is now `ca999a7d`). The sketch-tool commits went to package 7.
- **Sketch names:** a duplicate name is refused at `sketch.create` from this pin on (ASCII case ignored, as upstream),
  but `sketch.edit` still finds a sketch by its name matching case exactly, and `solid.extrude` takes a step id only;
  upstream ignores ASCII case and extrudes by name too.
- **Why:** Behaviour inside ported commands, UI commits and process drift are easy to lose between pin moves.
- **Effort:** human S / CC S per bullet, except the UI triage (human M / CC M). **Priority:** P2. **Depends on:** the
  sketch packages for their bullets; nothing for the rest.

## P2 — Upstream changes found at 54dafd85, not ported yet

- **What:** The `54dafd85` triage (CHANGELOG "pin moved to 54dafd85") recorded a decision for every change to a
  ported unit; each row's `notes` names the upstream commit and PR. These are the *adapt* decisions, grouped by where
  the work lands (a few items marked below have since been decided or ported).
  - **Owner decisions first** (they shape several bullets below):
    - ~~Point merging (e0c7fe50d0, #20489)~~: decided 2026-12-13, follow upstream; ported at `0d753a90` (CHANGELOG
      "ports at 0d753a90", `docs/cad-api.md` §9). The commands that came with it are in "Upstream changes found at
      0d753a90".
    - ~~Fillet corners (b6bed2ad52, #20464)~~: settled upstream at `0d753a90`: `turn: auto` now mitres first and
      sweeps a corner only where the mitre does not build (e195282641, #27140), which is what NuoCAD on OCCT does.
    - Finish an open sketch implicitly (c07793a42d, #19654) when another edit begins, or keep refusing with
      `disabled`.
    - ~~Port `sketch.constraint.pierce` (#24515) or exclude it~~: decided 2026-12-20 (`docs/plans/2026-12-18-3d-sketches.md` Q3), port as step P (still `not_started`).
  - **Small, independent (S each):** `sketch.constraint.horizontal` / `.vertical` (#22453); `sketch.cancel` after
    Undo reopened a finished sketch (#23059); Equal refuses mixed kinds and holds both half-axes of two ellipses
    (#24229); Fix on projected geometry says why (#2523); Break with `points` on a shared corner (#21905); `pin`
    drops the point-on-curve a new Coincident implies, for trim, extend and break (#15619; re-record the sessions
    it moves); Move takes riding free points along (#15697); the MCP `file.save` reports "can't write <path>"
    instead of an internal error naming the temp file (#22253); the overlay's `rejectedModes` for the new keys NuoCAD
    refuses (`file.new` `new_tab`, `file.save` `linked_bodies`, `inspect.measure` `within`/`mode`/3-64 `items`,
    `solid.extrude` `to2`/`to_offset2`/`symmetric_offset`/`extend_to_face`/`to_body_apart` (`taper2` and
    `through_all2` were ported 2026-12-14),
    `solid.fillet` `fit: keep_edge` and `turn`).
  - **Rectangles (S each):** `equal?` (#22070), `rotatable?` (#21919), corner and centre snaps (#18757).
  - **Profiles and extrude (S-M, M):** the gap rule, a region crossing closed loops shut off but none holds is not
    material (72cadd418, #19963; a recorded session may move); twin-region picks recorded by curve sides
    (#22572, #23295) in `src/sketch/profiles.ts` and `src/ops/replay.ts`.
  - **Sketch modify (M each):** fillet of two parallel lines by a half circle with `end` (#16238); Symmetric twin
    corners for fillet and chamfer (#18075, #23285); chamfer keeps the sharp corner and dimensions from it (#10865);
    points held onto a curve bound trim and break pieces (#18811); offset joins touching sources with an arc
    (#8107) and chains through busy corners (#14788); rectangular pattern distance types (#24358).
  - **Sketch create and constraints (M each):** control-point spline `degree?`, `periodic?`, `control_polygon?`
    (#24183, #19482, #21013); Midpoint on an arc (#16986); Symmetry `mode: lines` (#24055); `sketch.finish` replies
    `failing` (#24339); a curve drawn from an offset corner gets its own point (#24788).
  - **Solver tests to pin (S):** a radius on an exact half circle drives it (#23548, #23859); Equal of two circles
    tangent to two long parallel lines stays redundant (#24148); linked lines keep their sense when a projection
    moves far (#17810); a large change does not collapse a hexagon (#19611).
  - **The UI triage** is done at `0d753a90`: see "Upstream changes found at 0d753a90".
- **Why:** Behaviour inside ported commands is easy to lose between pin moves.
- **Effort:** human S / CC S per small bullet, human M / CC S-M per M bullet.
  **Priority:** P2. **Depends on:** the owner decisions for the bullets they name.

## P2 — Upstream changes found at ca999a7d, not ported yet

- **What:** The `ca999a7d` pin move (CHANGELOG "pin moved to ca999a7d") compared 1,109 merged pull requests and recorded a
  decision for every ported unit (`notes` in the ledger). The 180 worth porting, with the NuoCAD file, the exact change,
  size and value, are in [`docs/plans/2026-12-13-ui-port-backlog.md`](docs/plans/2026-12-13-ui-port-backlog.md), "PORT at
  ca999a7d"; those that wait for a feature NuoCAD lacks are in its "WAITS at ca999a7d". They were read, not reproduced.
  - **Reading newer solidcraft files:** upstream's design format went from 102 to 108. `SOLIDCRAFT_FORMAT` in
    `src/solidcraftImport/file.ts` still names the old one, so files saved by 0.77.0 need the reader extended first.
  - **`measurement.*`** (measurements kept in the design, new upstream) is in scope since this pin move and needs a
    Measure between items, which NuoCAD does not have.
  - **`surface.convert_to_nurbs`** is in scope with the other surface commands and not mapped yet.

## P2 — Upstream changes found at 0b976da3, not ported yet

- **What:** The `0b976da3` pin move (CHANGELOG "pin moved to 0b976da3") recorded a decision for every change to a ported
  unit; each row's `notes` names the upstream pull request. The port round that followed (CHANGELOG "ports from
  0b976da3") took the fixes to what NuoCAD has. What is left:
  - **Owner decides:**
    - What a two-distance chamfer's first distance is measured from in a tilted component (#38474).
  - **`solid.pipe` on an arc tighter than its radius** is refused; upstream builds the true shape there (39,473 mm³ for
    60 mm wide with a 1.5 mm wall round a half circle of 15 mm between 40 mm legs, 325,894 mm³ without the wall). A
    prototype that joins the legs to the bend's own solid built a valid one at 12 sizes, with upstream's volume at the three
    compared. On a spline upstream refuses it too (#38478).
  - **A pipe or sweep round a very sharp corner** (155° and 159° in the two found) is refused now and then where upstream builds it: OCCT
    leaves the joined parts in two pieces, or invalid (2 of 240 random routes, e.g. a 16.3 mm pipe on a leg of 5.7 mm, an
    arc at 159° to it and a line).
  - **A square sweep along a spline in space, then round a corner**, has the right volume and up to 8 extra `mitre` faces
    of at most 0.013 mm² at the corner: its walls there are B-spline surfaces about 2.5 µm off the next leg's (a 4 mm square
    along the cubic (0, 0, 0), (0, 0, 20), (20, 0, 30), (20, 20, 40) and on to (20, 60, 40)). They get in the way of a fillet
    on that corner's edges.
  - **`solid.sweep` toward a direction** leans the section where the path runs partly along the direction, on smooth paths
    too (a 6 mm square along an arc of XZ from (0, 0) through (8.787, 21.213) to (25, 29.5), toward X: 1,062 mm³, upstream
    1,514.64, which is what perpendicular gives), and its corners are still OCCT's own: too short a leg has a wrong volume,
    and a direction slanted to a flat path with corners is refused. Mending it changes saved shapes, so it needs a marker.
  - **A sweep refused for its path** is still built first; a pipe is not, since reading the volume of a folded one may not
    end (stopped after 40 s). A pipe folded by a later change of its path is built, because it keeps its body with a
    warning: tighten a bend under a pipe to see it. The 15 folded shapes tried all came back; the next one need not.
  - **A hollow sweep whose bore the kernel cannot cut** is refused in its general words about bodies that meet, without a
    word of the path's corners: the cut comes after the fallback that joins the stretches (1 of about 670 random ones).
  - **OCCT's own corner between two straight legs**, kept where nothing speaks against it (`mitres_hold`), now and then
    makes a solid of the wrong volume that it calls valid, for a section a little off square (1 of 473 random ones, before
    2026-12-25 too): a disc of radius 0.985 mm on a plane 0.2° off square, along (0, 0) to (14.7, 0) and on 10 mm at a corner
    of 100°, has 71.23 mm³ instead of 75.29 with the plane leaning away from the turn, the right volume leaning into it. The
    section's area as seen along the path times the path's length would tell, and `mitred_solid` could take over.
  - **Sketch:** Fillet and Chamfer on a corner of a rounded outline's offset (#34725) and at the end of an offset line
    (#36142); saying which lines a fillet used up (#36174, #36464; both run again on replay, so they need a marker); a
    whole circle moved off the plane (#35526); the T-junction half of #35217 (#28556); `canvas.edit` `height` with
    handles (#10190, #27375); `free_ends` on an offset (#33260); `redundant` and `determined_by` in a constraint's reply.
  - **Parameters:** a change that a sketch cannot take is refused after the design was rebuilt with it, so the refusal
    takes as long as the change would; upstream looks at the sketches that stand alone first (#33947). A line fixed after
    the dimension it would block still moves with the change, by NuoCAD's rule that a Fix pins its points where they are then
    (`docs/cad-api.md`); upstream refuses. A fillet radius that reaches a full round is not a parameter's yet (#29573).
    A distance typed as a difference that comes out negative (`w - 30 mm` at `w` = 20) can't return to that side from
    exactly 0: `w` = 30 lands, then 20 is refused with "dimension value -10", though 40 lands. Upstream writes the
    dimension down turned over, `-(w - 30 mm)`, so there 20 lands again and 40 is refused. `negates` in
    `src/ops/sketchTakes.ts` tells a turned-over value by its text and does not know the side such a one began on, S.
  - **An imported Bézier whose handle lies on its own end** lands without that handle, one degree lower, so the curve is
    a little off the file's (upstream does the same). Common in SVGs; keeping the handle as a point of its own mends it.
  - **Solids:** an emboss that reaches the end or side of a cylinder wall (#34408, #34921, #37716); a round that opens a
    closed cavity (#34856); more than 1,000 picked edges (#35430, #35919: measure OCCT first); the apex of a profile that
    a taper closes (#37645); a tapered circle within about 5% of its tip is refused, as OCCT cannot build it.
  - **Surfaces:** Fillet and Chamfer where one surface ends inside the other, or the seam crosses several faces (#36238,
    #36170); Match on a closed target chain; Trim that keeps the nearest piece for a point on none; Patch about a centre
    for upright walls on round rims. Extending a free curve's surface in natural mode goes farther than the distance (10 mm
    asked, about 36 mm built; old, and mending it changes saved shapes). Thickening a cap with a curved, closed rim takes
    10 to 13 s.
  - **Files:** 3MF that writes a part once and places it (#36143); a truncated STL's own words never show in Insert Mesh,
    which refuses it earlier as no mesh file. A STEP file whose length unit is a `CONVERSION_BASED_UNIT` pointing at a
    missing entity crashes the OCCT module (NuoCAD's own, found 2026-12-25).
  - **App:** the other rows of the UI backlog plan's "Triaged at 0b976da3". Undoing a join into a hidden body does not
    hide that body again, as visibility is not part of undo.
  - **Agent views (the agent-views plan):** the agent cursor that fades after 60 s without use (#34425).
  - **Body lists that follow a step (#23780, #35016)**, what the port left out (`docs/plans/2026-12-25-step-bodies.md`):
    `body_features` with a copy (`solid.move` `copy: true`) and on `surface.thicken`; a body field in the app for Loft,
    Revolve, Thicken, Stitch and Remove, which agents reach through MCP; `tool_body_features` on Split Body, and the params on
    Scale and the other upstream commands that take them, when each is ported.
    A move records where a listed step's bodies stood in components it has not met yet only when the owner of generated
    steps is rebuilt (`recordGrownFrames`, `src/ops/cadops.ts`). To see it otherwise: move a cut by its step, amend the
    cut to take a body of another component too, then turn that component: the body's share of the move turns along.
    A sketch edited after a move to use an edge of a body reads the edge as it stood before the move whenever a shape
    drawn from the sketch stands before the move, also where the move takes another body than the shape's (`openEdited`,
    `src/ops/replay.ts`): a move waits for every solid step before it. To see it: a block with a pocket, another body
    moved 50 mm, then the pocket's sketch edited to project an edge of that body; the edge shows where the body is while
    the sketch is open and goes back 50 mm at Finish Sketch, which since 2026-12-27 warns of it (`staleOutlines`). To
    keep the edge where it shows, a move by name would wait only for steps that can change its bodies, which changes the
    order saved designs build in.
  - **New functionality worth a plan of its own:** Solid Sweep (#33511), STEP files stored as triangles (#36700), Helix
    (#33821), Inset Surface (#36052), 3D constraints (#30619, #33351).
- **Why:** Behaviour inside ported commands is easy to lose between pin moves.
- **Effort:** S to M per bullet, the new functionality M to L each. **Priority:** P2 unless a bullet says otherwise.
  **Depends on:** the owner decisions for the bullets they name.

## P3 — Ribs: what the 2026-12-25 port left

- **What:**
  - **A drafted wall along a closed ellipse or closed spline, along the sketch's normal, takes 5 to 11 s to build.** The
    result is right; the time goes into cutting the ring's inner loft out of its outer one (`betweenBands` in
    `src/ops/ribWalls.ts`, `loftProfiles`). Lofting the two rings as one hollow solid would avoid that boolean.
  - A drafted wall along the normal whose chain joins a line and a spline has a narrow face of its own at the corner (14
    faces where upstream has 13). The shape is the same.
  - `touching` (upstream makes each piece of a join a body of its own) and `copies_keep_side` (a pattern of
    features repeats the wall as it was built, so a copy always keeps its side) are refused by name.
  - A wall along the normal whose spline bends tighter than the wall is thick is built upright, but refused with a draft.
  - A rib in the sketch's plane whose outline would cross itself is refused with the reason (5 of 220 random ones; three
    of the five were nearly right without the check).
  - A blank `draft` is refused, where upstream takes it as none; a blank `depth` is taken. The catalogue's schema for
    `draft` would have to allow it.
  - With `whole_curves: false` (how upstream's older designs are built) a wall along the normal that is thicker than an
    arc's radius shows the arc's end as two pieces of one flat face, `side:<curve> end edge` and `#2`, numbered by where
    they lie: a round on one can go to the other when a curve is added. To see it: an arc (20, 20) to (23, 20) through
    (21.5, 21.5), a line (20, 20) to (20, 8), thickness 4, a round on `side:a1 end edge|top`, then take the line out.
  - A 5 mm wall along a spline that bends at about 1 mm radius takes 19 s to build, a 10 mm one 29 s.
  - `extend` on a line that meets the part's wall at a slant leaves an open wedge beside that wall (656 of 681 mm² in one
    case), as upstream does.
  - A wall that reaches an arc's centre leaves out a small half-disc there (19.24 of about 19.63 mm²).
  - A wall along the normal that crosses itself has a curve's side in two pieces, `side:a1:right` and `#2`, numbered by
    where they lie: they can swap when another curve changes. To see it: l1 (5, 10) to (16, 34), a1 (5, 10) to (5, 28)
    through (9, 19), a2 (5, 28) to (16, 15) through (8, 19), thickness 2, curves l1 and a1, then a1 and a2.
  - Where the part's surface breaks one curve's side of a wall into several pieces (a far side that runs over a step, a
    foot cut by a groove), those pieces are numbered `#2`, `#3` by where they lie, as everywhere in NuoCAD, so a round on
    one can pass to its neighbour under the same curve. Pieces of different curves never share a name.
  - Not tested: `extend` from a spline's end, the face names of wall pieces kept behind a thin plate, and a closed ring
    along the normal with `whole_curves: false`.
- **Why:** Ribs along open chains, the ordinary ones, are not affected.
- **Effort:** S for the ring, the others only when asked for. **Depends on:** nothing.

## P3 — 3D sketch curves and constraints: what is left (2027-01-01)

- **What:** Agents have `sketch.helix`, `sketch.intersection_curve`, `sketch.project_to_surface`, `sketch.constraint.along_axis`
  and `sketch.constraint.on_plane` (`docs/plans/2027-01-01-agent-cad-commands.md`). Left:
  - **In the app:** dialogs for the three curve commands, tools and glyphs for the two constraints, and the freedom of 3D curves
    (`wires_solve`) shown beside the sketch's own. The app draws the curves, and its Pipe and Sweep take them as paths.
  - **The other 3D constraints and dimensions** (also #30619 a midpoint in 3D and #33351 curves of another sketch as operands):
    steps W4 (the 3D solver and its constraints) and W5 (constraints between 3D curves and the model) of
    `docs/plans/2026-12-18-3d-sketches.md`. The solver's request `solveWires` runs upstream's 3D solver, so each kind needs its
    form in the request, its command's 3D operands and its tests.
  - **Include 3D Geometry** still makes planar geometry; linked 3D curves exist now for it to make (step W7).
  - **Mesh bodies** are refused by the three curve commands.
- **Priority:** P3. **Depends on:** nothing.

## P3 — Linked designs and broken links: what is left (2027-01-01)

- **Linked designs in a deleted component:** a link whose component was deleted still counts when `component.insert_design`
  checks that designs do not link each other in a circle (`linksIn` in `src/project/content.ts`), because an undo or a
  further placement can bring it back. So the insert is refused although the link is not visible. To go on: undo the
  delete, break the link, delete the component again.
- **A linked STEP file placed outside a deleted component loses its link:** `file.insert_step` with a link while
  component Part is active, `occurrence.copy` of its component to the root, `component.delete` Part: the body stays,
  `component.links` no longer lists it. It did so before this pull request as well. A linked design keeps its link there.
- **A suppressed link whose bodies the design changed, after a package or a break:** the copy shows the same design, but
  when several suppressed features are brought back in it together, a body that had been moved out of or into the link's
  component can stand elsewhere or be missing. To reproduce: link a design with `structure` and `translate` `[0, 0, 80]`,
  move a body of the own design into its component, suppress the link, drill a hole in the body, package, and bring
  everything back in both designs: the original's hole misses the body, the copy's cuts it.
- **An import inside a broken link leaves its component when it is removed:** after `component.break_link` with a STEP
  file or a design linked inside the linked one that kept its bodies without history, retracting that import takes its
  bodies and leaves its empty component; for a linked design, an amend of `name` or `translate` is accepted and changes
  nothing. Delete, rename or move the component itself instead.
- **Priority:** P3. **Depends on:** nothing.

## P3 — Section Analysis: what is left (2026-12-27)

- **What:** the section view is built (`docs/plans/2026-12-27-section-view.md`), with all seven `inspect.section` commands.
  Left:
  - **Export Current View as DXF cut by the section** (upstream `801501a34a`) comes with `file.export_view_dxf`.
  - **Inches in the dialog:** `document.units` now records the design's unit, but the app's dialogs (Section Analysis
    included) do not read it yet and stay in mm.
- **Why:** neither keeps anybody from cutting a model open.
- **Effort:** S each. **Depends on:** the export on `file.export_view_dxf`, inches on reading `document.units` in the UI.

## P3 — Split Body: what the 2026-12-25 port left

- **What:**
  - A split takes the bodies, planes and sketches of the active component only, as the other solid commands do.
  - An extension's own steps cannot split a body into several (`Disabled`); one piece kept by `trim_planes` with
    `trim_piece` works there. Its rebuild amends the steps it made by their names in the builder, and pieces have none.
  - The dialog picks one curve of a sketch, as upstream's; a chain of curves is an agent's (`curves`), and an edit keeps it.
    It does not show the point that chose the piece with the name (`keep_name_at`), which an edit keeps, nor `body_names`.
  - Switching Result from Keep All Pieces to Keep One Piece drops a tool that is no plane; upstream has it back when the
    result is switched again.
  - Paste New copies a split inside the component it copies. One that another component makes in a copied body is frozen:
    the copy has the shape the split left, and no split to edit (`bringModeOf`, `src/ops/pastenew.ts`).
- **Effort:** S each, the extension steps M. **Priority:** P3.

## P2 — Upstream changes found at b01cd951, not ported yet

- **What:** The `b01cd951` pin move (CHANGELOG "pin moved to b01cd951") recorded a decision for every change to a
  ported unit; each row's `notes` names the upstream commit. The port round that followed (CHANGELOG "ports from
  b01cd951") took the offset, DXF, extrude-profile, Break/Trim, circle-line fillet and `inspect.measure` items and
  all 10 UI PORT commits; `sketch.dimension` `far` with the x/y circle dimensions followed (CHANGELOG
  "sketch.dimension far"). What is left:
  - **`sketch.dimension` leftovers:** two points (and a line) still choose their axis by NuoCAD's older
    `autoOrientation`, where circles now use upstream's `linear_axis` (a tenth past the ends, the pull seen from the
    end passed); moving the points to it changes where existing text reads horizontal or vertical (S; ask the owner
    whether recorded dimensions may change). The Dimension tool picks only the open sketch's entities, so upstream's
    clicks on a body's round edge (03376f9a2a, 53e60edac1) wait for the tool to pick model edges.
  - **Offset leftovers:** a driving dimension on an offset whose arcs meet tangent stays refused (NuoCAD keeps an
    offset arc's own arc rules in the solve, so the joint would be held twice); upstream's
    `offset_pinned_point_curve` (Fix and drag of a solved offset's points) waits on the #28023 Fix guard in the
    0d753a90 section.
  - **Extrude-profile leftovers:** upstream's enclosed-gap rule (#19963); the self-crossing outline warning for
    `solid.emboss` and `surface.extrude` (upstream warns for every feature that takes profiles).
  - **Circle-line fillet leftovers:** a line whose part past the circle is held (or whose length is held) is
    refused until the T-junction work (#28556) is ported; `end` (which of two crossings) is not ported; the UI
    Fillet tool does not send its click as `at`.
  - **Sketch Move/Copy leftovers:** `sketch_move_classic`, expressions in the fields, Tab between fields, arrows giving
    way head-on in the flat plane form, the anchor snapping to points and non-line curves, the nearer of two rings
    seen on top of each other taking a press (the 3D Manipulator itself landed with step W2 of
    `docs/plans/2026-12-18-3d-sketches.md`).
  - **UI leftovers:** V on a feature row or canvas is caught by the voice-note listener's default V key (owner
    question: leave it, let V through when features or canvases are selected, or move the voice-note default); each
    sketch's grid choice is saved with `sketch.options` `grid` since step W1 of the 3D sketches plan (done 2026-12-20);
    upstream's red tint for cut faces in previews; the construction-window half of e82b91ef5b.
  - **Scroll wheel in the browser (0efc31d7, #16464, ported 2026-12-20):** no agent reaches the setting, because no
    preference has an MCP route yet (upstream's `ui.prefs` control); it only decides how a person's wheel moves the
    view, so it goes in with the first preferences tool. Not yet tried with a real smooth-scrolling mouse.
  - **Refused for now (overlay `rejectedModes` and `rejected`):** `sketch.move` `spatial`/`rotation`, 3D operands
    of Perpendicular and Tangent, `sketch.insert_dxf` `three_d`/`layers`/`by_layer`/`flatten`, `file.save_mesh`
    `curved_faces`.
  - **New in-scope ids (not_started rows):** `engine.script_types`, `solid.living_hinge`, `surface.rebuild`
    (`parameters.group.*` (4) landed 2026-12-20 in step P1, `select.dimensions_on_click` 2026-12-27,
    `file.export_face_dxf` and `model.select` 2027-01-01).
- **Why:** Behaviour inside ported commands is easy to lose between pin moves.
- **Effort:** S each. **Priority:** P2. **Depends on:** the owner questions named above.

## P2 — Upstream changes found at 0d753a90, not ported yet

- **What:** The `0d753a90` pin move (CHANGELOG "pin moved to 0d753a90") recorded a decision for every change to a
  ported unit; each row's `notes` names the upstream commit and PR. These are the *adapt* decisions not ported in
  that round, grouped by where the work lands. None is started.
  - **Sketch target with none open (M):** every sketch tool that takes `sketch` now works on that sketch with no
    sketch open, and by name (1ecf02aeb3, #25959); NuoCAD takes `sketch` only as the open sketch's id
    (`editedSketch` in `src/ops/cadops.ts`). It is a widening, so old logs replay.
  - **Small, independent (S each):** `inspect.measure` names the failed feature of a body that did not build
    (4312e960f7, #30249); `sketch.intersect` counts a lone linked point as present only when it reads the same
    bodies (#30183, `geometryPresent` in `src/sketch/link.ts`); a picked loop whose curves were all deleted is
    left out with a warning at replay (#31105, `selectProfiles`); Perpendicular of a line and a circle or arc
    holds the line through the centre (#29416); a `sketch.dimension` length set to 0 and back parts its ends
    (89b2d13699; `aligned` meaning distance, #26398, came with `far`); Fix refuses to release an offset-pinned point (#28023); model
    operands for `equal.curves`, `horizontal_vertical.points` and `curvature` a/b; `sketch.offset`
    `construction` (#29333); Move keeps a held point and moves the rest (#24823); Mirror about an origin or
    construction axis (6634b6e282); Trim of a whole source releases a line-and-arc offset (#26522); the conflict
    refusal names the clashing constraint and its operands (5356b80b75, #18474); Export DXF saves no empty file
    (#29043); `auto_constrain` keeps the measured value (#26188, if NuoCAD rounds).
  - **With the point merge (S-M each):** `sketch.detach_point` (take one curve's end off a point other curves share,
    a new point at an offset or distance, optionally tied back by a constraint) and `sketch.unlink_curve_group`
    (equal or parallel) came with e0c7fe50d0 (#20489); a Coincident on a point already at a line's Midpoint reports
    that Midpoint (#20489); the Coincident tool's UI says when two points merged (the reply's `merged`).
  - **Medium (M each):** a curve pick matched by its loop order (#30310, with the twin-region item above);
    the conflict probe (75d880c685); Midpoint
    shifts a dimensioned slot whole (#26218); tangent at the touch point on conics (3c271adf90; splines and
    ellipses landed 2027-01-01); Break reuses held points (#30180, with #18811); the Extend rewrite (#25266, #25534) and
    extending splines and conics; fillet of crossing circles (#2379), T-junctions (#28556), spent lines
    (115a21ef64), released offset lines (#24878); a patterned circle trimmed opens into arcs (#27474).
  - **Large (L each):** live cut of projected curves by Trim, Extend and Break (#8979, #28710); chamfer of arcs,
    conics and open splines (af3fe2ee00); pattern spacing dimensions and driven offsets (d9264764d1,
    1bf65d3bf5); `solid.fillet` `overflow: keep_edges` built on OCCT, where OCCT fails today (#30567, #24737).
  - **Refused for now (overlay `rejectedModes`):** extrude `to_next`, `keep_removed`, `whole_curves` and the
    component keys; fillet `faces`, `overflow`, `type: two_distance`; `file.save` `cache_level`;
    DXF `curves`.
  - **UI:** the triage at `0d753a90` (9,890 commits since `2741cd9a`) put 267 commits in PORT, 4,134 in WAITS and
    5,489 in IRRELEVANT; the lists are in `docs/plans/2026-12-13-ui-port-backlog.md`. None of the PORT commits is
    ported; `ui.baseline` moved to `0d753a90` so the next triage starts after them.
- **Why:** Behaviour inside ported commands is easy to lose between pin moves.
- **Effort:** human S / CC S per small item, M / S-M per medium, L / M per large; the UI backlog human XL / CC L.
  **Priority:** P2. **Depends on:** nothing (the point-merge decision, 2026-12-13, was to follow upstream).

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

## P3 — The log loader's folding budget, by bytes

- **What:** `parseLog` (`src/log/file.ts`) folds the log again after a head move before checking the next amend, within `MAX_FOLD_WORK` entries in all. Count the bytes folded instead (a fold JSON-copies every op's params on the path: a crafted 246 MB log of large extrudes and 4,400 undo/amend pairs passes the entry budget and takes about 280 s), and count the path, not every entry (undone branches are not folded). Also: an unknown amend key in a refusal is not shortened as the live `brief()` does.
- **Why:** The budget should bound time; today it bounds entries, and it can refuse a long real history with about a thousand undo-then-amend moves.
- **Pros:** A local change in one function; the round-4 tests in `tests/project.test.ts` cover the behaviour around it.
- **Cons:** Byte counting adds a size walk per fold, or an estimate.
- **Context:** /ship scoped fix-check notes, 2026-11-18 (construction replay branch).
- **Effort:** human S / CC S. **Priority:** P3. **Depends on:** nothing.

## DONE (2026-12-24) — A recording with a conflict resolution

- **What:** `tests/sessions.test.ts` (`UNCOVERED`) is now empty and gates `resolution` entries; five recorded sessions under `tests/sessions/` (`construction-planes-rebound`, `step-import-changed-file`, `step-link-siblings`, `step-link-update`, and `benchcad-topup_pcb_standoff_plate_axial_hole_rev_compute`) contain and replay `resolution` entries.

## DONE (2026-11-18, the container) — The project file: a zip of the log and its assets

- **What:** One file per project: a zip that holds the document's entry stream (`log.jsonl`), a small manifest with the container's own format version, and every binary the project uses as a file named by its content hash (`assets/<sha256>.<ext>`), which log entries reference by that name. It is the general container, sized for what comes later: reference images behind sketches (the next item), session recordings for replay (camera, selection, tools; one sidecar per recorded session), textures, material maps and environment images for renderings, imported STEP and mesh files, a thumbnail. Rules to settle with it: a reader keeps files it does not know when it writes the project back; identical content is stored once; the log stays readable on its own (a project without assets is still a plain entry stream, and test fixtures stay plain JSONL); the manifest version is separate from the log's schema version, so a new asset kind does not migrate the log.
- **Why:** Save and open do not exist yet (`file.save` is `not_started` in the ledger; the log lives only in the worker's memory). Three features wait on the same container, and each would otherwise invent its own.
- **Pros:** One loader and one writer for everything a project carries; binaries stay out of the log entries; one file to send or attach to a bug report.
- **Cons:** A zip is opaque to `git diff`, and it cannot be appended to cheaply: autosave writes entries to working storage (OPFS or IndexedDB in the browser) and the zip is written on save and export. The reader takes hostile input: it needs bounds on entry count and expanded size, and must refuse path traversal, duplicate names and a hash that does not match.
- **Context:** Owner decision, 2026-11-18 (zip confirmed for recordings, then widened to the whole project); built in step 1 of `docs/plans/2026-11-18-construction-replay.md`, which has the layout. `docs/design.md` "The Document Specification" already separates the entry stream from its storage, and "Log schema versioning" proposes the header entry. Upstream made the same choice: `docs/design-container.md` at `122f1135` (`.sc`: `container.json`, `document.json`, `blobs/<sha256>.<step|mesh|png|jpeg>`, at most 10,000 entries, 256 MiB per part, 512 MiB in total, ZIP64 and path traversal refused, nothing extracted to disk, plain JSON still read and written). Take its bounds and refusals; the layout differs because NuoCAD's document is a log. `src/util/sha256.ts` already hashes.
- **Effort:** human M / CC S. **Priority:** P2. **Depends on:** "A log loader that checks what it loads" (the zip reader hands it the entry stream).
- **Landed:** `src/project/container.ts` reads and writes the zip with upstream's bounds and refusals (`E_PROJECT_*` codes), keeps files it does not know, checks asset hashes; File › New, Open, Save and Save As in the app (`src/ui/file.ts`), extension `.nuocad`. Still open: entries that reference assets (the canvases item below is the first). Autosave landed 2026-12-30, in IndexedDB.


## P1 — Reference image behind a sketch (upstream's canvases): steps P3 to P5 of the plan-scans plan, landed

- **Moved (2026-12-13):** the owner took `canvas.*` into scope and asked for the port; `docs/plans/2026-12-13-plan-scans.md` P3 (core), P4 (placing it in the UI) and P5 (`canvas.to_sketch`). The item below is kept for its context and the agent note.
- **P3 landed (2026-12-13):** the six placement commands in the core (`src/ops/canvas.ts`, `canvasops.ts`, `cadops.ts` `canvas.*`), the image as a project asset (`src/ops/assets.ts`; `asset.add` in the runtime, the MCP server's file read; saved in and reopened from the `.nuocad` file), canvases in the snapshot and `get_state` (`State.canvases`: plane, centre, size, angle, opacity, flip, visible, locked, anchor and world corners), anchors that follow their sketch after every solve, the browser SVG rasteriser (`src/ui/canvasSvg.ts`), and the `canvases` recorded session. Left for P4: drawing the image in the viewport, the Insert Canvas dialog (rasterising an SVG with `rasterizeSvg`), a Browser row to hide, lock and delete, Edit and Calibrate interactions, and a missing asset shown as such; the app's asset reads (`asset` requests) for a canvas being drawn. Left for P5: `canvas.to_sketch`.
- **P4 landed (2026-12-13):** the canvases in the app. The image is drawn in the viewport (textures cached per asset and freed, a placeholder for a missing asset). The Insert Canvas dialog covers PNG, JPEG and SVG, the SVG rasterised. Edit, Calibrate and Straighten are dialogs, with point picks that snap to sketch points. A selected canvas drags on its plane. The browser has a Canvases folder with upstream's context menu, and the Delete, F2 and V keys work on canvases. Left for P5: the tracer. The disabled "Canvas to Sketch" and "Trace Region..." items in `canvasMenuItems` (`src/ui/canvasActions.ts`) are where it hooks in. `canvasAssets.bytes(asset)` gives the image's bytes. `canvasHit` (`src/ui/canvases.ts`) and `canvasAt` (`src/ui/viewport/canvasPick.ts`) turn a click into the image's uv and a point on its plane, for picking a colour region.
- **P5 landed (2026-12-13):** `canvas.to_sketch`, the tracer (`src/ops/canvasTrace.ts`), with NuoCAD's own PNG and JPEG decoders (`src/image`) that give upstream's pixels, the traced curves recorded in the step so replay never traces, and Canvas to Sketch and Trace Region (with a live preview) in the browser's canvas menu. (`canvas.decal` landed 2026-12-14 as step P11.) Left: a JPEG cut off mid-scan can decode its last blocks differently from upstream's zune-jpeg, and the sketch form of `compare_picture` (`sketch.picture` landed 2026-12-20).


- **What:** Place a scanned or downloaded 2D image on a plane as a see-through background and sketch over it. Upstream has this as the `canvas.*` namespace (`crates/engine/src/cmd/sketch_canvas.rs`, seen at `122f1135`): `canvas.insert` (PNG or JPEG; plane, centre, width in mm, angle, opacity, flip, name), `canvas.edit` (the same keys plus visible and locked), `canvas.calibrate` (two points on the image and their true distance: scales it about the first), `canvas.straighten` (two points along a line of the image: turns it level or upright) and `canvas.delete`. First slice: those five, the image drawn in the viewport under the sketch overlay, and a Browser row to hide, lock and delete it. Not in the first slice: `canvas.decal` (an image on a body's face) and `canvas.to_sketch` (tracing the image into curves).
- **Why:** Re-sketching a shape from a drawing is a common way to start a part. The owner's case (2026-11-18): an aircraft three-view as the background for its outline sketches, one view per plane, calibrated by the wingspan.
- **Pros:** A person can start from a drawing instead of typed coordinates; each command is a small unit with no kernel or solver work.
- **Cons:** `canvas.*` is outside the ledger's scope block (no rows, no catalogue entries), so the scope grows first. The document stops being text only.
- **Context:** Owner request, 2026-11-18. The image is an asset of the project file (the item above): a file named by its content hash that the `canvas.insert` entry references, so one three-view placed on three planes is stored once and no entry carries megabytes. Upstream does the same in its container (`image_blob`) and embeds base64, at most 16 MiB, only in its plain JSON format. Canvas steps build no geometry, so replay skips them and a geometry fingerprint ignores them; a replayed session still shows the image.
- **Later, for agents (owner note, 2026-11-18):** sketching over a reference is also work an agent can do by looking at the image: read the calibrated canvas, find the outline, and draw it with the same sketch commands a person uses, each step with its intent. The MCP surface as planned (`docs/cad-api.md` §6) answers in JSON only; the one picture foreseen is upstream's `screenshot` as `view_screenshot` (guide §4), a perspective picture from the viewport's camera, which is not enough here. It needs a read tool of its own, a picture of one sketch plane: orthographic and square to the plane, drawn off screen so the person's viewport does not move, with the millimetre position of its corner and the millimetres per pixel in the reply, so a pixel converts to sketch coordinates; layers to choose from (the image alone at full opacity, the sketch alone, both, a millimetre grid, the ids of points and curves); and a region in millimetres to ask for, so the agent zooms into a wing tip instead of reading it off the whole sheet. It is 2D drawing, no 3D renderer, and it serves any sketch, with or without an image. The second half is a number to correct against: upstream's `compare_picture` (`docs/mcp.md` at `122f1135`) overlays the model's outline on a reference picture and reports the overlap and the gaps in mm at stations; the sketch form reports how far the drawn curves lie from the image's edges. Upstream's `canvas.to_sketch` is the non-AI form: it traces a clean dark-on-light drawing into lines and splines with no understanding of what the views show; an agent can tell the top view from the side view, skip dimension lines and lettering, and use symmetry. This follows the hand-usable feature (the owner's order: a human-usable app before any AI workflow).
- **Effort:** human M / CC S. **Priority:** P2. **Depends on:** the project file (the item above), and adding `canvas.*` to the ledger's scope.

## P1 — Plan scans to sketches (the plan)

- **What:** `docs/plans/2026-12-13-plan-scans.md`: SVG import with a filter set, SVG fuzzing, canvases and their
  placement, the canvas tracer, a compute bridge for heavy local software (Unlimited-SVG now, Wingwright's
  aerodynamic analyses later), booleans, `solid.emboss`, NuoCAD's own `solid.engrave`, and a planned three-view-to-solid
  mode (P10).
- **Context:** Owner request, 2026-12-13. Decisions: HF Endpoint and HF Space routes for Unlimited-SVG (not fal.ai),
  booleans before emboss and engrave, one commit per step.

## P2 — Emboss onto the curved faces the cylinder wrap does not take

- **What:** `solid.emboss` wraps profiles round a cylinder wall and lays a sketch off the wall onto it since 2026-12-14
  (CHANGELOG). Still refused as not ported (cause `not_ported`): a wall that is not a rectangle in angle and height (a
  slot or a notch cut across it, a slanted end: upstream reads its edges exactly, `emboss.rs` `wall_outline`, `holds`,
  `WallEdge::meets`); a ring of faces tangent to each other, a pick on it standing for the ring's face under the text
  (`features_more.rs` `ring_face_under_text`, #22845, #21423); a partial wall carrying on onto a tangent flat beside it
  (#5358's chain); and any other curved face (sphere, torus, free-form: upstream projects along the sketch's normal onto
  an `offset_faces` + `thicken` slab). A wall carrying an earlier emboss keeps profiles out of the box round each hole,
  where upstream lets a profile sit in a hole's box clear of its edges. Also not ported: expressions and unit strings for
  depth, offsets and angle.
- **Why:** Lettering on a knob with a flat cut, across a rounded edge, or on a domed lid.
- **Context:** `src/ops/emboss.ts` (`planWrap`, `WallNotPorted`), `src/ops/replay.ts` (`embossOnWall`, `wrapOnWall`),
  the kernel's `wrap` and `faceSurfaces`' `holes` (`kernel/ops/src/sweeps/wrap.rs`, `surfaces.rs`), at `0d753a90`.
- **Effort:** human L / CC M. **Priority:** P2. **Depends on:** nothing.

## P3 — A feature dialog's build ahead: what T-4536 has that NuoCAD does not

- **What:** Upstream evaluates a feature window's Join ahead, off the window thread, so OK takes it
  (`crates/ui-egui/src/op_auto.rs` at `0d753a90`: `OpCheck`, `join_ahead`, `hold_ok`, T-4536). NuoCAD's live preview
  already builds the boolean in the worker, and since 2026-12-13 OK of the same call at the same revision lands under the
  preview's step id, so the replay memo hands it that build (`src/ops/cadops.ts` `AHEAD_COMMANDS`, `mintStep`: Extrude,
  Emboss and Hole); OK pressed while the preview of the current fields is out waits for it (`useApply`, as `hold_ok`). Left:
  (1) a build for inputs since changed cannot be asked to stop: the worker runs one request at a time and OCCT's
  booleans take no progress or cancel hook, so a stale preview runs to its end (the store's coalescing drops the queued
  ones, upstream's `DETACHED` keeps up to two running); this needs an interruptible kernel call or a second worker.
  (2) `QUIET_MS` (250 ms of still inputs before a new check starts while one runs) is not ported: NuoCAD's preview is
  also the live feedback of the handle drags (the extrude arrow, the emboss marker, ring and depth arrow), which a quiet
  time would hold still for the whole drag; it needs a cheap tool-only preview beside the boolean, as upstream draws.
  (3) Revolve, Loft, Sweep and the basic solids, which upstream also builds ahead, are not built ahead here (`AHEAD_COMMANDS`).
- **Why:** A Join on a heavy body costs seconds; OK should not pay for it twice, and typing a value should not queue
  builds nobody sees.
- **Context:** 2026-12-13, the plan-scans P8 follow-up. `tests/emboss.test.ts` ("lands under the build its preview
  made") and `tests/ui-emboss-ok.test.ts` pin what is ported.
- **Effort:** human L / CC M for (1) and (2). **Priority:** P3. **Depends on:** nothing.

## P3 — Engrave: curved faces, tool libraries, tighter bends

- **What:** `solid.engrave` (NuoCAD's own, P9 of `docs/plans/2026-12-13-plan-scans.md`) refuses a curved `face` and a
  sketch tangent to a cylinder wall (cause `not_ported`), a bend tighter than the groove's half width, and a sketch not
  parallel to the picked face. Left for later: engraving onto a cylinder or a ring of tangent faces (the curves wrapped
  as the emboss wrap above would wrap them, the tool's axis on the surface normal); a tool library (named bits with
  their angle, tip and diameter, kept with the design or the user's preferences, picked in the dialog); bends tighter
  than the groove (the tool's swept envelope, or a union of tool solids along the curve, where the sweep folds over
  itself); expressions and unit strings in the tool's fields; a curve picked by clicking a chain picking the chain.
- **Why:** V-carving and engraved lettering on curved parts, and the same bits reused across designs.
- **Context:** 2026-12-13. The kernel seam has `sweep` and `revolve` (`kernel/ops/src/sweeps/`); `src/ops/engrave.ts`
  builds the tool's section, finds where its solids of revolution go and the tightest bend.
- **Effort:** human L / CC M. **Priority:** P3. **Depends on:** the emboss wrap above for curved faces.

## P2 — Finding profiles among many overlapping curves takes seconds

- **What:** `findProfiles` (`src/sketch/profiles.ts`, run by every change report) spends seconds inside its work cap
  when a sketch holds many curves drawn over one another: an SVG of 1400 repeated small shapes (cubics and lines on
  a handful of points) takes 9 s to insert, nearly all of it in `cutPair` (`freeNearest`, `segmentCrossings`); 2000
  repeated rectangles take 2 s. The work cap (`PROFILE_WORK`) counts a spline piece as one unit, as cheap as a line pair.
- **Fix:** weigh the cap by what a unit costs (a spline pair's nearest-point search is far dearer than a line pair), or
  find coincident curves (the same kind on the same points) once and cut one of them.
- **Context:** Found by the SVG fuzzer (plan-scans P2, `tests/svg-fuzz.test.ts`), 2026-12-13: the `many` and
  `use-bomb` mutations; a long run (`SVG_FUZZ_ITERATIONS` in the thousands) reports such cases as `slow`. Outside the
  importer, so not fixed there.

## P3 — Idea: calibrate a canvas's scale from its dimension text

- **What:** A plan or part drawing carries its own scale: dimension values ("3.50", "1200", "Ø 40") beside dimension
  lines. Read them and the lines they label, and calibrate the canvas from them instead of asking for two points and a
  distance (`canvas.calibrate`). With several dimensions the scale is a fit, and the residual says whether the drawing
  is to scale at all (a drawing marked "not to scale", or a scan stretched by the scanner, shows up as disagreeing
  dimensions). The same pairs can be offered as driving dimensions on the traced or vectorised sketch.
- **Why:** Calibration is the step a person most often gets wrong (two points picked a few pixels off on a long plan
  give a scale off by a percent); the drawing already says what its lengths are.
- **How it could work:** Unlimited-SVG's output keeps lettering as `<text>` with positions (plan-scans P6), which the
  Insert SVG filter drops from the geometry anyway: pair each number with the nearest dimension line (a line with
  arrowheads or ticks at both ends, P1's "arrowheads and ticks" class), read units from the title block or the
  numbers' size (mm vs m), then a least-squares scale. Without the model, an OCR pass over the canvas image would do
  the reading.
- **Context:** Owner idea, 2026-12-13, from the Unlimited-SVG discussion (P1, P3 and P6 have since landed).

## P3 — File the solidcraft inconsistencies as upstream issues

- **What:** Open issues on `tangency-labs/solidcraft` for: stale `screenshot` tool description ("CPU render" vs GPU, `crates/mcp/src/tools.rs:183`); `Remote::call` retry may double-apply `engine.execute` (`crates/mcp/src/backend.rs:186-188`); `execute`/`batch` params not schema-validated; skills' "no distance limit" edge-pick note now stale (`skills/solidcraft-modeling/SKILL.md:40`); README 75/76 vs oracle.md 83/83; `NOTICE:13` lists one vendored crate while six are vendored; README licence badge links a missing `LICENSE`; repository URL disagreement (`bherbruck/` vs `tangency-labs/`); `xtask i18n --add-missing` key form (`cmd.<dotted id>` vs underscores, unconfirmed); whitespace runs in tool descriptions (`crates/mcp/src/tools.rs:186,191,193`); the MCP layer never sends `control.pending`, so the 60 s timeout path is unreachable from MCP; Redefine Sketch Plane onto a plane facing the other way refreshes the projections (mirrored in the sketch's coordinates) but keeps each offset's walk-relative distance (`OffsetChain` records no side; `redefine_sketch` in `crates/engine/src/cmd/browser.rs` at `578451de`, read not run), so a copy made inside a projected face lands outside it (NuoCAD keeps a closed loop's inside, `keepSide` in `src/sketch/offset.ts`, 2026-11-22; open chains keep the walk's side in both); the SVG reader (`crates/io/src/svg.rs` at `54dafd85`, found by NuoCAD's SVG fuzzer, 2026-12-13) reads an arc's flags written with nothing after them (`a1 1 0 011 1`, SVG's path grammar, as svgo writes them) as one number `011`, so the arc is dropped; and its reference work cap (`MAX_USE_WORK`) counts elements only, so a fan of references to a group holding much text (or, upstream, comments, which it parses again on every read) runs for minutes while the element count stays under the cap (NuoCAD counts text pieces too). The first ones were read at `f9342aa8`; what each means for a port is in `docs/solidcraft-porting-guide.md` §14.
- **Why:** Good citizenship toward the project whose code NuoCAD takes; fixes flow back into the vocabulary NuoCAD ports.
- **Pros:** Cheap; builds a relationship with upstream.
- **Cons:** Outward-facing; the owner decides tone and timing.
- **Context:** Found when upstream was read at `f9342aa8` (2026-10-19). The full list is kept outside this repository, in the owner's private research.
- **Effort:** human S / CC S. **Priority:** P3. **Depends on:** owner approval.

## P3 — Attribution checker

- **What:** A script that fails when a file under `src/` or `spec/` carries an `Adapted from solidcraft` marker (guide §2.2) without a row in `ATTRIBUTION.md`, mirroring solidcraft's `cargo xtask assets`.
- **Why:** Keeps the MIT notice obligation mechanical once code is ported.
- **Pros:** Small; prevents silent licence drift.
- **Cons:** None left to wait for: the first adapted file, `src/sketch/curves.ts` (2026-11-18), carries the marker and its `ATTRIBUTION.md` row, checked by hand.
- **Context:** Deferred by the 2026-10-18 CEO review (P5: no abstraction before the problem exists).
- **Effort:** human S / CC S. **Priority:** P3. **Depends on:** nothing.

## P2 — Exposure-policy eval: typed tools vs execute+catalogue

- **What:** Once a runtime exists, run ten oracle recipes under two MCP exposure policies (one tool per method; `execute` + `list_commands` + a scriptable TS SDK) and record completion rate, tool-call count, silent-error rate, latency and model cost per task.
- **Why:** Both CEO voices (2026-10-18) said the exposure default should be chosen by task success, not by the D12 token count; large tool lists degrade selection.
- **Pros:** Turns a taste decision into a measured one; the first skills are written against the winning policy.
- **Cons:** Needs the pilot slice and an MCP server; costs model tokens.
- **Context:** Plan §7 and §10 (hybrid recommended provisionally); D12 records the token floor. Clients to compare: Claude Code and Codex.
- **Effort:** human M / CC S. **Priority:** P2. **Depends on:** nothing (pilot slice and MCP server are built).

## DONE (2026-10-20) — Move the pin past 3b4db52c

- **What:** The pin moved to `e9b1a077` (139 commits past `f9342aa8`, `3b4db52c` included); the triage and the decisions are in `CHANGELOG.md` and the ledger rows' `notes`.

## P1 — Sandbox the upstream build in the weekly sync

- **What:** `scripts/solidcraft-sync.sh` (through `solidcraft-extract.sh`) fetches and builds a new upstream head with `cargo build` and runs the resulting `solidcraft-cli`, with the maintainer's full user rights. Build and run it in a container or sandbox with no network after the fetch, and ask before building a head that is not the pin.
- **Why:** Upstream (`tangency-labs/solidcraft`) is third-party code; `build.rs`, proc-macros and new crates run at build time. The solidcraft-sync skill lets an agent trigger this weekly.
- **Pros:** Closes the one path where this repo executes code it has not reviewed.
- **Cons:** Needs a container setup on macOS (or a Linux CI job); slower sync.
- **Context:** Raised by the /ship adversarial review (2026-10-19, Step 11, Claude subagent finding 8; the owner deferred it as needing judgment). The fetch output lands in `fetch.log` only. Raised again on 2026-11-16 (Codex structured review P0, Claude adversarial finding 4), deferred by the owner as its own PR: since `ungerik/solidcraft-sync-fixes-v1` the sync prints the build inputs (`rust-version`, `build.rs` files, every crate version and source) before the build, but still starts `cargo build` right after. A cheaper first step than a sandbox: end the sync after the git-only sections when the build inputs changed, and build only on an explicit `--build` that the skill asks the user for.
- **Effort:** human M / CC S. **Priority:** P1. **Depends on:** a decision on where the sync runs (laptop vs CI).

## P2 — One document's WebAssembly trap stops every document

- **Completed:** 2026-12-30. After a trap the kernel starts again inside the same worker or process, and every open document is
  built anew from its log at its next request (the kernel plan, "Crashes and recovery", "As built"). Still open, and kept under
  "To observe" of the kernel plan's entry: an operation that hangs.
- **Known limit:** after a crash while a converted solidcraft design's bodies are put into their components (`moveBodies` in
  `src/solidcraftImport/convert.ts`), later groups of that step can be left out, and are named in the report.

## P2 — Incremental replay

- **What:** Every mutation folds the whole log and replays the whole path; the memo keeps the kernel calls down, but the walk itself is linear per mutation, so a long session is quadratic. Replay from the first changed step instead (the log knows which step an entry touches).
- **Why:** An agent that adds hundreds of sketch entities pays for every earlier one on each call.
- **Pros:** Removes the main CPU growth path the adversarial review found.
- **Cons:** Needs a dependency index over steps; more state to keep right across undo/redo.
- **Context:** /ship adversarial review 2026-10-19 (Codex finding 3). The memo bound (`MEMO_LIMIT` in `src/ops/replay.ts`) bounds memory, not the walk.
- **Effort:** human L / CC M. **Priority:** P2. **Depends on:** nothing (runtime and MCP server are built).

## DONE (2026-11-18) — A log loader that checks what it loads

- **What:** `parseLog` (`src/log/file.ts`) refuses a schema newer than the code, an unknown command, a record whose index, parent or revision is not what the entries before it give, a head target outside `-1 <= to < index`, a repeated operationId and malformed lines, each with a stable `E_LOG_*` code and its line; a torn last line is dropped with a warning. `DocumentLog.append` refuses a bad head target and `path()` throws on a parent that does not point backwards. Negative fixtures in `scripts/tests/run.sh` through `scripts/project.ts check`.

## P2 — get_state payload

- **What:** `get_state` returns every step's face and edge geometry (about 90% of its payload); return roles and indexes by default and geometry on request. (Its second half, redo from the log's head entries, landed 2026-11-18: `DocumentLog.redoTarget`.)
- **Why:** MCP payloads are model context.
- **Pros:** Smaller tool results.
- **Cons:** Changes `get_state`'s shape and the spec.
- **Context:** /ship review pass 2, decision D10 (deferred to the unit that owns each: runtime/MCP).
- **Effort:** human S / CC S. **Priority:** P2. **Depends on:** nothing (runtime and MCP server are built).

## DONE (2026-10-21) — Freeze replay-derived decisions when a step lands

- **What:** Op and amend entries carry `decided` (docs/design.md, "Recorded decisions"): a sketch edit's points, curves and constraints under the ids it minted, an extrude's index picks as `{curves}`, a fillet's index picks and rebinds by index as roles. The `retargeted` guard and the dimension value pins (`scale`) are gone; amends and retracts of earlier steps land and later steps keep what they named. It also settles the P2 item "Stable sketch entity ids across retracts".

## P3 — Lazy fillet topology, cheaper topology extraction

- **What:** Fillet results compute their topology eagerly though nothing references a fillet's edges yet; the extrude's names (`topology_of` in `kernel/ops/src/extrude.rs`) match every edge against every face's edges (O(faces × edges)).
- **Why:** Each is CPU spent on every new body or solve.
- **Pros:** Faster replays once bodies get larger than a box.
- **Cons:** None of them matters at pilot sizes.
- **Context:** /ship review pass 1 (D6) and pass 2 (D10).
- **Effort:** human S / CC S each. **Priority:** P3. **Depends on:** nothing (fillet roles landed 2026-12-13).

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
  - ~~**A model clone per edit**~~ and ~~**two hashes per finish**~~: done 2026-12-22 (CHANGELOG "Faster start, sketching and distances": models are shared and copied before a write, each hashed once).
  - **Uncoalesced dry runs:** the Dimension tool's re-derivation sends a `dryRun` on every pointer move that crosses an orientation boundary. Unlike `requestPreview`, these are not coalesced, so they queue in the single worker ahead of Enter. Fix: one request in flight with the latest pending, and drop an answer whose text position no longer matches.
  - ~~**Viewport rebuilds**~~ and ~~**standalone points per tick**~~: done 2026-12-22 (the same entry).
- **Why:** Drawing in the browser feels it first: each click costs two replays of the path, and big sketches slow every orbit and hover.
- **Pros:** Halves the replay work per edit.
- **Cons:** The trial state must be provably the state the append would build (same revision, same step id).
- **Context:** /ship pre-landing review 2026-10-20 (performance, deferred item 14), and the 2026-10-21 re-run (D1 item 12, deferred). The memo keeps solves down; the walk and the second replay remain. Related: "Incremental replay".
- **Effort:** human M / CC M. **Priority:** P2. **Depends on:** nothing.

## P3 — The app loads every command's description at its start

- **What:** the app's worker carries `src/runtime/generated/command-docs.json` (399 kB), which only `list_commands` and
  `describe_command` read. Load it when an agent first asks for one of them.
- **Why:** measured 2026-12-24 on the app build: 61 kB of the worker's 754 kB compressed, so about 25 ms of a first visit at
  20 Mbit/s, and about 5 ms of every start to parse it. A visitor without an agent never uses it.
- **Pros:** the start loses nothing to a file it does not need.
- **Cons:** `CadRuntime.handle` answers at once, and `nuocad` exports `CadRuntime`: an app that makes one itself would have
  to load the descriptions first, which changes the package's interface.
- **Context:** tried in the 2026-12-24 clean-up with `import()` in `src/runtime/commands.ts`, awaited in `answer.ts` before the
  `commands` and `describe` requests and in `loadCadRuntime`, and taken out again for that reason.
- **Effort:** S. **Priority:** P3. **Depends on:** the owner's word on the interface.

## P3 — An amended dimension's further trials rebuild the solids after its sketch

- **What:** where the solver leaves a point on the wrong side, an amend of `sketch.dimension` is tried from up to three other
  starts (`src/ops/dimensionAmend.ts`). Each trial replays the whole design, though it reads only the sketch. End a trial's
  replay once the last step of that sketch has its result.
- **Why:** a triangle's extrude with 8 holes, its distance amended from 75 to 10, was built 4 times where once is enough
  (2026-12-24). In a design whose rebuild takes seconds the amend takes several times that. It is rare: 75 to 40 needs no
  second trial.
- **Pros:** refused sketch amends get cheaper too.
- **Cons:** a replay that stops early must not drop the later steps' memo entries (`evictStale`), and has to run whole where a
  sketch reads across mirrored components.
- **Effort:** S-M. **Priority:** P3. **Depends on:** nothing.

## P2 — The surface area of a body with a spline wall is off

- **What:** `inspect.measure`'s `area_mm2` of a body with an extruded spline face, by up to 2 % seen. `area_of` in
  `kernel/ops/src/measure.rs` integrates such faces by OCCT's fixed order. Volumes are right.
- **Reproduce:** extrude by 15 the profile of a fit point spline through (5, 12), (12, 18), (20, 13), (28, 19), (35, 15)
  closed by lines to (5, 0) and (35, 0): 2395.24 mm² measured, 2393.42 by its triangles at 0.0005 mm. "spline and line"
  in `tests/fixtures/web-grids.json`: 4006.24 measured, 4013.92 upstream, 4013.85 by the triangles.
- **How:** an extruded face with its natural bounds is its curve's length times its height; others knot span by knot
  span. Found with `solid.web` (2026-12-25), older than it.

## P3 — Web: what the 2026-12-25 port left

- **A pattern's copy of a web or a rib is the same walls moved.** Upstream builds each copy again against the part where it
  stands (#4593), so its copy reaches a floor that lies lower there. To see it: a box 40 × 30 × 6 with one 40 × 30 × 3
  joined beside it, a wall 2 thick from 15 up along the normal on the first, a rectangular pattern of it 40 along x: the
  copy ends 2 above the lower floor, and the step warns that a piece doesn't touch the body. `Applied`'s `again` in
  `src/ops/replay.ts` is the place; `copies_keep_side`, refused by name, would then say which side a copy grows to.
- **What:** a mirror of the step itself: NuoCAD's mirror copies bodies. With `whole_curves: false` a wall along a spline
  keeps some flat faces apart that upstream merges (174 for 164, the same solid).
- **Names that still go:** where walls cross, their one top is named after the first of them in `curves`: take that wall
  out, and a step on the top asks for its face again. And with `whole_curves: false`, a wall in the sketch's plane of its
  own whose depth stops short of the part keeps its short flat sides apart while it is the only one, and merges them once
  the web has a second wall, which renames them. To see it: a plate 80 × 60 × 3, a sketch at y = 30 with the lines
  (10, 10)–(30, 10) and (50, 10)–(70, 10), a web on the first, thickness 2, depth 4, a chamfer on an edge between
  `top@l1` and a `side:l1#n`, then the second line added: the chamfer asks for its edge. Neither moves a step silently.
- **Otherwise than upstream, on purpose:** walls that find no part in the design are one body, not one each, because a
  step makes one body; a join whose walls all lie inside the part says that it adds nothing.
- **Context:** `docs/cad-api.md` (the paragraph on `solid.web`), `tests/fixtures/web-grids.json` (111 grids with
  upstream's volumes, areas and face counts).

## P3 — Fuse several profiles at once

- **What:** An extrude of several profiles fuses the pieces one after another (`kernel/ops/src/extrude.rs`), so n profiles cost n − 1 fuses that each grow. Fuse them in one boolean (or a balanced tree).
- **Why:** A sketch with many islands extrudes slowly.
- **Pros:** Linear-ish instead of growing fuses.
- **Cons:** None at pilot sizes.
- **Context:** /ship pre-landing review 2026-10-20 (performance, deferred item 14).
- **Effort:** human S / CC S. **Priority:** P3. **Depends on:** nothing.

## P3 — Simplifications the review advised

- **What:** Fold `profiles.ts`'s private point-in-polygon `inside` into `src/geom/polygon.ts` `insidePolygon` (the other copies use it since the 2026-12-18 simplification pass); use `pixelSize` where `SketchOverlay.mmPerPx` repeats it; drop `Icon.tsx`'s unused `accent` and `title` props; replace the store's `fitRequest` counter (one caller, the nav bar's Fit) with a direct `fitView()` call; let `SnapInput` take curves only (its `lines` form is used by one test); drop the sketch overlay's theme subscription, which only forces re-renders; move the Extrude and Fillet dialogs' remaining shared plumbing (the preview request and dialog-error effect, the apply body) next to `useApply`.
- **Why:** Each is dead or duplicated code a later port would trip over.
- **Pros:** Less code; one place per rule.
- **Cons:** Touches many UI files for no behaviour change.
- **Context:** /ship pre-landing review 2026-10-20 (maintainability advisories, deferred item 14). The Ubuntu font is in the P1 UI item.
- **Effort:** human S / CC S. **Priority:** P3. **Depends on:** nothing.

## P3 — A message history the status chip can open

- **What:** The viewport's status chip says "for all messages of this session" but only logs them to the developer console (`Viewport.tsx`), and a status line clears after six seconds. Port upstream's message list (or a small panel) so a person can read an earlier error.
- **Why:** An error that scrolled away is otherwise lost to anyone without developer tools.
- **Pros:** The store already keeps the last 200 messages.
- **Cons:** A new panel to place and style.
- **Context:** /ship pre-landing review pass 2, 2026-10-20 (Codex design voice, deferred by the owner).
- **Effort:** human S / CC S. **Priority:** P3. **Depends on:** nothing.

## P3 — One operationId per user action

- **What:** The runtime mints the idempotency key for every mutation, so a retry after an unclear failure (a `failed` answer whose mutation may have landed) is a new operation and can land twice. Let the client mint the operationId per user action, carry it in `Mutation`, and reuse it when retrying.
- **Why:** The core's retry protection (committed results by operationId) then covers the UI too.
- **Pros:** Small protocol change.
- **Cons:** The store must remember the key of an action until it settles.
- **Context:** /ship pre-landing review pass 3, 2026-10-20 (red team, informational; deferred by the owner).
- **Effort:** human S / CC S. **Priority:** P3. **Depends on:** nothing.

## Completed

### P2 and P3 — Sketch solver: what was wrong with PlaneGCS

- **What:** Distances between crossing circles up to 5.5 mm off, twisted slots, arc lengths and mirrored arcs reported as
  solved that were not, and wrong counts of degrees of freedom; running out of memory far below `MAX_ENTITIES`, with a size
  check that did not count equations; moving other points than upstream when a dimension changes.
- **Completed:** 2026-12-28, with solidcraft's Rust solver in PlaneGCS's place (the kernel plan's step KS3): every solved
  sketch is held against its constraints, and a connected group may have 4,000 unknowns.

### P1 and P2 — Sketch: what the 2026-11-22 round left, but the UI half

- **What:** What the round that closed "where the merged features collide" left: a mirrored broken circle failing after
  a Move (P1); a negative value typed into a dimension edited through `sketch.toggle_driven` not flipping it; the replay
  player applying no `display` event; Tangent Arc from a fit point spline's end refused; an ellipse whose centre is
  dimensioned to fixed geometry shrinking; Offset of an open chain after a mirroring Redefine keeping the side of its
  walk; and the UI half of sketch axes and model edges as operands (still open, under the entry's own title above).
- **Completed:** 2026-11-23, #40 (CHANGELOG, "what the 2026-11-22 sketch round left"),
  one commit per item: the arc closing a cycle about one centre held without its implied radius
  (`src/sketch/planegcs-arcs.ts`); `toggle_driven` flipping a negative distance as upstream's `parameters.change`; the
  player showing the recorded display settings, the viewer's own coming back; Tangent to a fit point spline held per
  solve pass and Tangent Arc from its end, as upstream; a dimension on an ellipse's centre holding it so it keeps its
  size as upstream's solve does (the entry's claim that upstream moves only that point held only for an ellipse without
  axes). The open chain is left as it is: upstream's `OffsetChain` records only the walk-relative distance, so its open
  chains keep their walk's side as NuoCAD's do (`tests/sketch-offset.test.ts` pins it); upstream's closed loops do too,
  which is the fault NuoCAD's `keepSide` fixes, filed under "File the solidcraft inconsistencies as upstream issues".

### P1 — Mark the worker protocol as NuoCAD's

- **What:** The worker's messages were untagged: a host message shaped like a request cleared the open design, and one
  posted before the WebAssembly loaded was read as the hello.
- **Completed:** 2026-11-22, #41 (with the MCP library): every message carries `nuocad: 1`, both ends check it, and
  `serveRuntime` listens with `addEventListener`; `tests/library.test.ts` sends a host message shaped like a request
  (not answered) and one before the hello (not taken for it).

### P2 — Edit Feature keeps whole-body and whole-sketch selections

- **What:** Edit Feature opens an `{all}` fillet with no edges (OK then asks to select edges) and an extrude whose profiles are `"all"` with today's regions, which OK sends back as `{curves}` picks. Carry an `all` flag through the extrude and fillet dialogs: prefill it from the step and send `{all}`/`"all"` back (or leave the key out of the amend) unless the user changes the selection. (Since 2026-11-16 an extrude that names no profiles goes back as the default and keeps its `"nested"` rule; found by the /ship review of the sketcher port.)
- **Why:** A distance-only edit pins an "all profiles" extrude to today's regions, so a later sketch change that adds or splits a region makes it fail instead of extruding everything; an `{all}` fillet's radius cannot be changed in its dialog.
- **Pros:** Edit Feature round-trips every selection form the API accepts.
- **Cons:** Touches the dialog state, `editFeature`, `extrudeCall`/`filletCall` and the viewport's selection patching.
- **Context:** /ship re-run Red Team 2026-10-22 (D3 item 9, deferred). The dialogs have sent `{curves}` picks since the UI port.
- **Effort:** human S / CC S. **Priority:** P2. **Depends on:** nothing.
- **Completed:** 2026-11-22, #33 (CHANGELOG, the 2026-11-22 Edit Feature and Fillet hover entry). The dialogs carry an `all` flag that a pick or clear drops (upstream `profile_selection_changed`); an amend with `profiles: null` re-derives an older default's decision.

### P2 — Fillet hover and clicks pick against the committed bodies while a preview is drawn

- **What:** With a Fillet preview shown, the viewport draws the preview bodies but hit-tests hover and clicks against the committed bodies and meshes (`Viewport.tsx` pickInput, `clickPick`), and draws the hover index on the preview mesh, whose edges are numbered differently. Hit-test what is drawn (the preview's bodies and meshes, and the ref from the same BodyView), or light the hover by ref as `lit` does.
- **Why:** After the first pick the edge lit under the cursor is not the one a click picks (2026-10-25 Red Team, third pass).
- **Context:** Edit Fillet has the same mismatch. A browser check is needed: the unit lane has no WebGL.
- **Effort:** human S / CC S. **Priority:** P2. **Depends on:** nothing.
- **Completed:** 2026-11-22, #33. Picking stays on the committed bodies, as upstream's `view_pick`; the hovered edge is lit over the preview from the committed mesh (`src/ui/viewport/hover.ts`), as upstream's `build_highlight`. Checked in the browser.

### P3 — Collapse toolbar panels as upstream does in a narrow window

- **What:** In a narrow window the toolbar's panel strip scrolls sideways (wheel or trackpad). Upstream instead moves promoted buttons into each panel's dropdown, drops the Sketch > Create labels, collapses panels to a caret, and finally adds a "»" menu of the remaining panels (`toolbar.rs:770-800, 1030-1056`). Port that.
- **Why:** Scrolling hides SELECT and FINISH SKETCH without saying they are there.
- **Pros:** Upstream parity; nothing is ever off-screen.
- **Cons:** Measuring panel widths in React.
- **Context:** /ship pre-landing review pass 3, 2026-10-20 (design; owner decision: keep scrolling for now).
- **Effort:** human S / CC S. **Priority:** P3. **Depends on:** nothing.
- **Completed:** 2026-11-22, #36. `src/ui/shell/toolbarFit.ts` ports `fit` (e9b1a077, #2108) and the toolbar draws its plan: Sketch > Create's labels shorten and go, panels hand buttons to their drop-down one at a time and collapse to one button over a caret, and the last panels go into a » menu; the strip no longer scrolls. The » menu lists its panels under headings, where upstream nests submenus (NuoCAD's menu has none). `tests/ui-toolbar.test.ts` checks upstream's fill_width_tests invariants over NuoCAD's SOLID and SKETCH panels at 700 to 1920 px. Found meanwhile: below about 650 px the window's grid column is wider than the window (the browser and viewport row's minimum width), so the toolbar fits the app's width rather than its own; and in a narrow window the app bar's document tab runs under its right-hand buttons, which upstream's test also checks (not ported).

### P3 — Allowlist the vendored icon markup

- **What:** `Icon.tsx` injects the upstream SVG masters as HTML; `renderIcon` recolours them and passes every other element and attribute through. Keep only geometry elements and paint/transform attributes (or fail `scripts/gen-ui-assets.ts` on anything else), so a future pin move cannot bring script into the app's origin.
- **Why:** Defence in depth for content copied from another repository.
- **Pros:** `tests/ui.test.ts` "render without active content" already guards today's masters.
- **Cons:** An allowlist must keep up with the masters' markup.
- **Context:** /ship pre-landing review pass 2, 2026-10-20 (security, informational; deferred by the owner).
- **Effort:** human S / CC S. **Priority:** P3. **Depends on:** nothing.
- **Completed:** 2026-11-22, #36. `src/ui/icons/allowlist.ts` names the elements (geometry, groups, `defs`, masks, clip paths, `title`) and the attributes (geometry, paint, transforms, `id`, `mask`, `clip-path`) a master may carry, `url()` only to `#id`, and no comment, doctype, entity or processing instruction. `scripts/gen-ui-assets.ts` stops before writing anything when an upstream master carries more, and `renderIcon` draws such a master as nothing. `tests/ui-assets.test.ts` passes every vendored master, refuses twelve hostile ones and runs the script against a stand-in upstream.

### P3 — Generate the icon palette from upstream's TOML

- **What:** `src/ui/icons/render.ts` hand-copies `palette.toml`'s roles and accents and parses `aliases.toml` with a regex reader. Have `scripts/gen-ui-assets.ts` read both with `Bun.TOML.parse` and write JSON that `render.ts` imports.
- **Why:** The copied colours go stale silently when the pin moves; the palette calls itself the single colour authority.
- **Pros:** About 20 lines fewer.
- **Cons:** One more generated file.
- **Context:** /ship pre-landing review pass 2, 2026-10-20 (simplification advisory on older code, deferred by the owner).
- **Effort:** human S / CC S. **Priority:** P3. **Depends on:** nothing.
- **Completed:** 2026-11-22, #36. `bun scripts/gen-ui-assets.ts --palette` reads the vendored `palette.toml` and `aliases.toml` with `Bun.TOML.parse` into `src/ui/generated/icon-palette.json` (also written by a full run); `render.ts` builds its role, accent, alias and default-accent tables from it, and the regex TOML reader is gone. `--palette --check` fails a stale JSON (`tests/ui-assets.test.ts` runs it). All 269 masters render identically in both themes and every accent. `theme.ts` still hand-copies `palettes.rs` (Rust, not TOML), so the shell redesign entry's re-run note now applies to it alone. Found meanwhile: a full run at `e9b1a077` reproduces the icons and TOML byte for byte but rewrites `src/ui/generated/commands.json` from the moved `docs/generated` catalogue, so re-vendor only with the shell redesign, as the script header says.

### P2 — Accessibility of the app shell

- **What:** Toolbar buttons carry `aria-label` (from the command registry) and `aria-disabled`, and the tool and dialog buttons `aria-pressed`; menus, dialogs and the sketch overlay carry no ARIA roles or labels beyond tooltips, a disabled row's reason and help are a native `title` only, and menus and dialogs do not trap or return focus. Add roles (`menu`, `menuitem`, `dialog`), labels and descriptions, and focus handling.
- **Why:** Screen readers and keyboard-only users cannot work the app; upstream egui has its own AccessKit tree to follow.
- **Pros:** Mostly mechanical once the registry supplies labels.
- **Cons:** The viewport itself stays pointer-first.
- **Context:** /ship pre-landing review 2026-10-20 (design/a11y, deferred item 14).
- **Effort:** human M / CC S. **Priority:** P2. **Depends on:** nothing.
- **Completed:** 2026-11-22, #36. Menus are `menu`s of `menuitem` and `menuitemcheckbox` rows (disabled rows `aria-disabled`, the lit row the active descendant), take the focus while open, close on Tab and give the focus back; every button that opens one carries `aria-haspopup` and `aria-expanded` from its first render. Dialogs and the Sketch Report are `dialog`s named by their title, with named fold buttons; the sketch palette is a named region. The S box is a combobox over a listbox of options. Icons beside a label are hidden from assistive technology, and the styled tooltip (`role="tooltip"`) describes its element while it shows. Dialogs do not trap the focus: they are not modal (the viewport takes picks while one is open, as upstream's do), so a dialog takes the focus only from nothing or from the button that started it (never from a field), Tab may leave it, and it gives the focus back on closing (`src/ui/shell/focus.ts`). `tests/ui-a11y.test.ts`. Left: the viewport stays pointer-first, and the browser tree and timeline have no tree or list roles yet.

### P1 and P2 — Sketch packages: where the merged features collide, and what the parallel merges left

- **What:** The two entries the 2026-11-21 review of the eight merged sketch packages wrote: combinations of two
  packages that failed, and work each package left to another.
- **Completed:** 2026-11-22, this branch (CHANGELOG "the sketch packages, made to work together"). Every item was
  fixed from a failing test, except these, found not to be faults: a dimension between a circle and its own offset
  copy lands and fully constrains the source in upstream too (built and run at the pin); Include 3D Geometry of an
  already projected rim lays a second copy in upstream too, while Intersect refuses it; a chamfer of a line and an arc
  is refused upstream too (the message now points to Fillet); a circular pattern's copy of a projected edge listed
  free did not reproduce (with a free centre it is free). Break's new piece and an offset's copy of a clockwise arc
  stay anticlockwise, as upstream builds them: the owner chose upstream's naming over a NuoCAD-only one, to keep
  porting simple (2026-11-22). What the round left is in "Sketch: what the 2026-11-22
  round left".

### P1 — Spline curves in the sketcher

- **What:** Port `sketch.spline.fit_point` (a curve through 2 to 500 points, `periodic` closing it) and `sketch.spline.control_point` as the sketcher's next unit, ahead of the other open items of "Continue the UI port" (1): the spline as a curve of the sketch model (`src/sketch/model.ts`), in the solver seam, in the profile finder (`src/sketch/profiles.ts`), as a `ProfileSegment` the kernel extrudes, and as two drawing tools.
- **Why:** The owner's order of 2026-11-18. Aircraft outlines are free-form, and an extension that should generate sketches a person can edit, where today it can only hand over point lists, needs the curve (`docs/plans/2026-11-18-extensions-mesh-assemblies.md`, decision 18 and step S1).
- **Pros:** Also what a hand-drawn fuselage section and a loft's guide rails need.
- **Cons:** Touches every layer of the sketcher; the solver question below may limit which constraints a spline takes.
- **Context:** Wingwright Studio's sketch plan found that planegcs 1.1.7 does not solve spline curves, so it made the control points solver points and kept the curve out of constraints (`docs/2d-sketch-editor-plan.md` on Studio's branch `ungerik/2d-shape-editor`). Check that against the version pinned here before choosing what Tangent and Coincident mean on a spline.
- **Effort:** CC M. **Priority:** P1. **Depends on:** nothing.
- **Completed:** #21 (2026-11-19), with `sketch.ellipse` and `sketch.constraint.curvature`. Which constraints a fit point spline's curve takes (planegcs had no natural cubic) was answered 2027-01-01: Coincident, Tangent, and Curvature (but not with an arc).

## P2 — Design links: what is left (2026-12-27)

- **What:** [The design links plan](docs/plans/2026-12-27-design-links.md) covers L1 to L5 (demos, embedded
  designs, hosted files, presentation and desktop links), now built. Work still open includes the following.
  - **L6 (GitHub links)** and **L7 (Dropbox links)** need link handling on top of the storage backends.
    Check cross-origin reads of shared Dropbox files first. `gh=` and `dropbox=` still report that they cannot open yet.
  - **L8, accounts:** after sign-in. The owner still has to choose between `/u/<username>/<design>` and a domain of its own
    (`hub.nuocad.com` or another).
  - **"Open in NuoCAD" in the chat's live 3D view.** `doc.link` in `nuocad-mcp` writes an `.html` file for a long link
    instead. The button needs an app-only tool answered in `nuocad-mcp`, its auto front, the bridge's relay and the tab, and
    a check of how long a link each client opens for a view (`ui/open-link`).
  - **The plugin's `design-part` skill ending with a link.** The plugin installs `v0.12.0`, which has no `doc.link`. When it
    moves to a release that has, `plugins/nuocad/PRIVACY.md` changes too: it says the server makes no requests beyond the
    computer, and `doc.open_link` with an address makes one. `--no-fetch` disables the server's own downloads.
    Add `--headless` to prevent auto mode from relaying to a tab that can still fetch the file.
  - **"Open in the desktop app" on the web page:** the app registers `nuocad://`, but a page cannot tell whether it is
    installed, and Windows may cut long addresses. Paste the original link into File › Open Link… and press Enter.
  - **How long a link Safari and Firefox keep** was not measured; Chrome keeps 1,900 KiB.
  - **`nuocad://` was tested up to the page,** not with an installed, signed app on each system.
  - **Back during opening.** Follow an edit link and go Back just as the app starts replacing the design.
    The copy can still open at that point. The checks for unsaved changes still apply.
- **Agent access.** Only the person can choose **Include my session** because it shares their views, clicks,
  voice notes and export history with anyone who gets the link. Headless `nuocad-mcp` has no interactive view,
  so it cannot play demos or follow `mode=view` or `mode=play`. An agent can make those links for the app to open.
- **Priority:** P2. **Depends on:** account sign-in for L8 (account links).

## P2 — Opening solidcraft designs: what is left (2026-12-28)

- **What:** [The plan](docs/plans/2026-12-28-solidcraft-files.md) covers SF1 (File › Open… and `doc.open` convert a `.sc`
  file), built. Still open:
  - **A converter with each ported feature.** A port of a feature in the plan's "Left out of SF1" adds its converter to
    `src/solidcraftImport/features.ts` in the same change. Offset face, sheet metal, split face, delete face and variable fillets
    are missing most often in solidcraft's own files.
  - **Bodies NuoCAD cannot build.** Reading the shapes solidcraft cached (`cache/bodies.bin`) would keep them as fixed bodies
    and let the report compare volumes. Today a shape that differs is not noticed when the bodies' names and number agree.
  - **Offsets of imported assembly parts (`body_offsets`).** solidcraft stores an offset for a part of an imported
    assembly whose component is placed elsewhere, which NuoCAD does not read. If the offset does not cancel out the
    component's placement (the component was put back at its parent's origin after the import), the body stands at the
    wrong place and the report does not say so. The other way round, a part moved out of its placed component can be
    reported as placed elsewhere although it stands right.
  - **Hidden bodies and sketches** come out shown.
  - **A `.sc` file on GitHub, Dropbox, Google Drive, OneDrive or S3** is not offered in Open, and Compare Designs takes none.
  - **Long histories.** The time grows with the square of the number of features (about 13 s for 400), and a conversion cannot
    be stopped. Depends on "Incremental replay".
- **Agent access.** Agents in the open app cannot open a file, a `.sc` as little as a `.nuocad`: a browser lets only the person
  pick one. `nuocad-mcp` can.
- **Priority:** P2. **Depends on:** the ports of the missing features.
