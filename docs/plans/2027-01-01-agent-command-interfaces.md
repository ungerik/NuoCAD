# 32 more commands for agents, with interfaces of their own

The owner asked on 2027-01-01 for 32 of upstream's commands that are made for a person in front of a window (a marker, a dialog, a
handle, a coloured view) and that an autonomous agent needs in another form: explicit references, a proposal to look at before a
risky change, and results as data. This file is their account: the last table names each id once, with its agent interface, tests and
what is left. The 78 commands of [2027-01-01-agent-cad-commands.md](2027-01-01-agent-cad-commands.md) are another thread's work; no id
is in both.

Ported at the ledger's pin, solidcraft `ca999a7d371d45aae4e5380d6d927442a1d949fd`.

## Boundary with the other work

This branch (`feat/agent-command-interfaces`) began at `b31f3fb1cef0e0510cd81605273af55b0d9a6039`, the tip of
`feat/agent-cad-commands` then. Commits up to that one are inherited. When the other branch moves or is squashed, only the commits
after it are carried over. What was taken in since, each time by putting this branch's commits on top:

- `bd4ebb26d6d187d08d3e9a9197615b5af940530a`, with the other branch's 27 sketch commands.
- `a0ea40e301d4c6753d783e1bc1958c5652ebce19`, with the fixes of the other branch's first review.
- `4844759614d0600b9db57641f9f351e02004fb6e`, with the fixes of its ten reviews and its documentation (pull request #171), on `main` at `ac14440344f29a412ca2926b079a86f78b5c3340` (v0.24.3).
- `46e10da235bc662bb402d33acc0a047b9ee0f6b4`, the other branch's squashed merge into `main` (v0.25.0). Nothing but the version differs from the line above.

## Rules for all of them

- **One trial for every risky change.** `read edit.try` runs any change on a copy of the design at the present revision: it answers
  what the change itself would answer, and what it does to the rest (bodies with their sizes before and after, features that break or
  work again, conflicts, requirements, freedoms of sketches). Nothing of it stays. The same call sent to `execute`, `batch` or `amend`
  with that `expected_revision` lands what was tried; optional `expected_document` (the design id) and `expected_files` (what each file
  the call names held — content hashes in the order the call names them) are also checked on `execute`, `batch` and `amend`, and
  `edit.try`'s `apply` carries both. A design that
  moved, another design or a file that changed since refuses the call as a `Conflict`. `batch` and `amend` read files as `execute` does,
  and resending a landed call with the same `operationId` after its file changed or is gone is refused as `Conflict` at `/operationId`.
- A change refuses by default what would do silent damage (a feature that worked and would fail, an order that has to change, work
  that would be set aside) and names it; a parameter of the command allows it.
- What only looks is a read, also where upstream's command changes what its window shows.
- References are `{step, role}`, step ids, occurrence paths and the design's revision; none is the selection, the open tab or the camera.
- A measure at samples says that it is one, how dense, and what it did not reach. Only bounds that hold for every point of a region
  are called proven.
- One change is one undo step, and a saved design gives the same result when it is opened again.

## What a proof of `document.certify_geometry` stands on

The kernel gives each face as what it is (`faceNets`: a plane, cylinder, cone, ball or torus by its formula, a spline as its Bezier
patches, and the borders in the face's parameters). Nothing is fitted. `src/ops/bounds/` then bounds the deviation over whole boxes of
parameters with interval arithmetic that rounds outward, and halves the boxes until every one is under the tolerance, a place above it is
found, or the work runs out. That gives `proven`, `disproven` and `indeterminate`.

- **A blend** of radius r: on every line across it, the circle through its ends and its middle has radius r, and the whole line lies r
  from the middle of the ball that touches it halfway, both within the tolerance.
- **A seam**: at each share along the edge, the two faces' points are that near each other and their normals that parallel.
- **An offset**: with `past_edges: true` (and for offsets that features promise), the claim is about the distance alone, which is
  `proven` for flat and round faces by their formulas, or by bounds over exact patches. Without `past_edges: true`, the face also has
  to lie over the other one itself, measured out and aside together: the answer carries `facing: {looked, past_edges}`, a place found
  past the other's edges is `disproven`, and the claim is `proven` only for a flat face over a polygon without notches (with
  `off_at_most` including what may reach past it by rounding). Otherwise the distance may be proven and the claim is still only
  `sampled` (which proves nothing), and the answer's `why` says so — for round and free faces also how closely sideways was looked.
  Sizes in claims may be given as texts or parameters.

What a proof takes for granted: that the kernel's answer is the surface it built, and that an edge's two borders share their parameter,
which OCCT keeps within the edge's tolerance. What it does not say: that the body is closed, free of self-intersections or what was wanted.
A surface with no exact patches (one turned from a spline, or an offset of a free surface without a shared base) is `sampled`.

## Joints

`occurrence.drag`, `component.capture_position` and `component.unlock` mean nothing without joints, so this branch brings a joint model
(`src/ops/joints/`).

- **What a joint is.** Two sides, each a frame on a placed part: on a face, edge, sketch, plane, axis or point by reference, or by its
  numbers. Seven kinds: rigid, revolute, slider, cylindrical, pin_slot, planar and ball, with limits. A joint belongs to the deepest
  component that holds both sides, moves that one's own placements, and holds wherever that component is placed.
- **Where parts stand.** The placements that the design keeps stay what counts. A joint is an entry of the log beside them and is
  evaluated when it is read: it `holds`, is `open` (an edit moved a face it stands on, with the gap) or `broken` (what it stood on is gone).
- **Who moves parts.** `joint.create` with `bring`, `joint.solve`, `occurrence.drag` and `component.apply_position`. Each works out where
  the parts go and keeps those placements, so that a replay needs no solver and gives the same design. `occurrence.move` and `.align`
  refuse to open a joint that holds unless `keep_joints: false` is passed (leaving the joint open for `joint.solve` to close); `.reparent`
  refuses. `edit.try`, `timeline.delete` and `file.revert_saved` name the joints a change opens. Mirrored placements count, and a mirror
  that the call holds or gives a place to is refused rather than moved along. `joint.solve` of one component refuses to open a joint of
  another, and a value a rigid joint rules out is refused.
- **The solver** is a least-squares one over the rigid groups, at most 64 that move at once, with loops, limits and repeated equations.
  Parts that no joint connects are solved group by group. An angle without limits turns the shorter way round, and the longer way where the
  shorter is barred; `joint.solve` and `occurrence.drag` stop at limits and never step across angles that limits leave out. A part that
  is grounded or held by the call stays to the last digit even when its place is given with rounded numbers. With more than four angles barred
  in one connected chain a call may be refused (ask for fewer at once, as the refusal says). A drag goes in steps, each a place where all
  joints hold within 1e-5 mm and 1e-7 rad.

Open decision for the owner:

- **Should an edit move jointed parts by itself?** Upstream places the parts anew at every rebuild, so a longer base takes the lid along.
  Here the edit lands, its answer and `joint.list` name the joints it opened, and `joint.solve` closes them. An agent sees each move of a
  part that way and can undo it on its own, but a person who only edits has to ask for the solve. Recommended: as built, with a
  Solve Joints button in the app once joints have a place there.

## Rolling the history back in the app (2027-01-02)

The owner asked for the history marker itself: roll back to an earlier feature, see the design as it was there, put features
in at that place, roll forward again. *(Decided 2027-01-02, owner)*: **the marker is not saved; a file always opens
complete.** `timeline.roll_to` above stays the read that looks without moving anything. Upstream's behaviour at `ca999a7d`
is kept but for what a log asks for (the last paragraph).

**What is rolled back.** The marker stands before one feature, or at the end. It is held like the Section Analysis on show:
state of the open design, shared by the app and every agent, never an entry of the log. That feature and everything after it
is left out of what is built, as if suppressed: it keeps its name, its place in the timeline and its expressions. What only
says something of the design stays in force although it was said later, as long as what it speaks of is there: parameters,
names, properties, colours, materials, saved sections. What places parts (`occurrence.*`) and makes components rolls back in
its order, since a sketch made there reads where a part stood.

**Where a new feature lands.** At the marker, which stays after it, so several go in one after the other. Its entry carries
`before`: the step it stands in front of. Folding the log puts it there, so the log and the file always hold the whole
history, and a replay needs to know nothing of a marker. A colour, a name or a property goes behind the last one said of the
same thing, so that it shows. On rolling forward the later features build on what is there then. One that no longer builds
stays in the timeline with its error, as after any edit, and the answer of the roll names those that failed by it.

**Undo and redo.** Each move of the marker is one undo step, in order with the design's changes; one that moves nothing
makes none. Undo of a feature put in while rolled back goes back to the marker as it was. A change that has to move the
marker (the feature it stands before is moved) takes it back with itself.

**Editing and deleting.** A feature in front of the marker is edited as ever. One behind it is refused with the way to it
(`timeline.rollback {feature}`); the app goes there by itself on a double-click. Deleting, suppressing, reordering, grouping,
renaming and changing parameters are about the whole history: they run on the complete design, so that what breaks behind the
marker is found and told, and the marker stays where it was among the features that are left. A moved feature takes the side
of the feature it is put next to. Commands that take a component with all its history (copying it as new, mirroring,
extracting, deleting, linking) are refused until the history is rolled forward: half a history would be copied.

**Saving and exporting.** Saving, autosave and the log's export write the whole history; results kept with a save are those of the complete
design. STL and STEP give what is shown, as upstream: the app asks before, and the answer has a warning. A STEP file with a stamp is refused,
since the stamp names the complete design, and Export on save writes nothing beside the design. The marker may not move while
a sketch is open.

**Joints and saved positions, saved views, groups, the unit.** They hold for the whole design and are not rolled back. A joint
whose part or face is behind the marker reads `rolled_back`, not `broken`: it holds nothing and is not solved. A saved position
is applied when all its placements are there. A joint or position made while rolled back is there at the end too.

**Agents.** An agent on the same design sees it rolled back: `get_state` has `rolledBack`, `document.inspect` marks the features,
and the answer of every change made meanwhile has `rolled_back`, which says where it landed and how to go to the end. It moves the
marker with the app's own commands: `timeline.rollback` (`position`, `"end"` or `feature`), `timeline.step_back`,
`timeline.step_forward`, `timeline.roll_to_start`, `timeline.roll_to_end`. An agent that wants to leave the marker alone uses
the read, or `batch` with `timeline.reorder_many`, which works on the complete design either way.

**In the app.** The timeline's four buttons, the marker drawn between two features and dragged along them, the features behind it
faded, a line over the view that says how many features are rolled back with a button to the end, and in a feature's menu
"Roll History Marker Here" and, behind the marker, "Delete … after Marker". The history rolls when the dragged marker is let go, so that a
drag is one undo step (upstream rolls at every feature it crosses). Moving the marker leaves the revision as it is, so what the app reads
of the design (weights, interference, a mesh to save) is read again when either changes (`rolledTo` in `src/ui/store.ts`).

**Where this differs from upstream.** `timeline.roll_to` is a read here. Changes are checked on the whole history for
more commands. Playing the timeline (`timeline.play`) is not part of this; the replay bar shows how a design was made.

## Work across design files

A linked design is a copy that this design holds (`assets/<sha256>.nuocad`) and the file it was read from. A revision of it is named by
the hash of what its history says (`content` in `component.links`), which is the same for the copy, the file and a log of the same steps.

- **An edit from here** runs in the copy, replaces it here for the components that `update` names, and only then goes to the file, which
  must still say what the edit was decided on. Writing a design file takes a lock file `.<name>.lock` beside it for the moment of the
  write; one older than 30 s is taken over unless the program that holds it still runs on the same computer (then after 10 minutes). Undo
  takes it back here; the file keeps it, and `component.links` then says the file is newer. Joints, poses and values that the link gives
  stay as they are, and the trial says what the edit would do to them.
- **What is brought over** is this design's own afterwards and bound by step ids, new ones here. Nothing links it to where it came from,
  but it says so (`source`, revision and content).
- **What the search reads** is files as they are on disk. It builds no design. A design whose file moved is still found by its history.

## Order

1. `edit.try`, history and document.
2. Finding, hidden geometry, cameras and saved views.
3. Geometry analysis, with the bounds.
4. Joints and poses, then linked designs across files.
5. Sketches, once the other branch's sketch commands are committed.

## The account

Status: `todo`, `built` (with tests), `partly` (what is missing is named), `blocked` (with the reason).

| Id | Status | Agent interface, tests, what differs from upstream |
|---|---|---|
| `timeline.delete` | built | Names features by step id or name. `dependents`: `refuse` (default; the refusal holds the whole impact), `delete` (they go too, each with why) or `keep_failing`. `unbuilt` lists suppressed or already failing features that use something deleted: with `refuse` they count, with `delete` they go too. Answers what went, what survived though it used something deleted, and the impact. One undo. `tests/agent-history.test.ts`, `tests/mcp-agent-history.test.ts`, session `reworking-the-history`. Upstream deletes the selection |
| `timeline.roll_to` | built | A read: the design built up to `after` / `before` a feature, a `position`, or the `first_failure`, on a copy, with its bodies and failures there and any other read answered there. It leaves the marker where it is (the section "Rolling the history back in the app"); the head does not move. Same tests |
| `timeline.move_to_group` | built | A named group by id or name; where other features stand between, it refuses with what a reorder moves and does, until `order` says `reorder` or `keep`. `evaluation_order` says whether the design is built in another order now. `document.inspect` lists the groups. Left: the app's timeline does not draw groups (`TODOS.md`). Same tests, demo `changing-the-timeline` |
| `timeline.use_rebuilt` | built | `file.save` with `results: measures\|shapes` keeps what the bodies came out as (`results.json`); the read `timeline.compare_saved` (own) says per body `same`, `differs`, `missing_in_rebuilt` or `missing_in_saved`; `use: saved` brings a saved shape in as an import with its provenance, `use: rebuilt` goes back. Refused for results of another state of the design. Same tests |
| `file.revert_saved` | built | The saved file (or a `revision` of the log) as a `head` entry carrying `from`: one undo step (also in a batch, where undo brings the state before it back; a revision inside one batch is refused). Answers what is set aside, what is brought back, whether the histories share their beginning, the impact, and the `recover` call that goes forward again (after a revert within a batch, `recover` goes back to before the whole batch). A file whose history left the design's is landed after the last entry they share. Nothing is deleted. Same tests |
| `body.remove_history` | built | Makes an independent body beside the parametric one, exact, in the component asked for, with its provenance and the features and parameters it no longer reads; the original stays. Upstream drops the features. Same tests |
| `browser.find` | built | A read over the bodies, components, features, groups, sketches, construction geometry, canvases, saved views and joints of the design: `text` (with `*` and `?`, a name or an id), `kinds`, `component`, one placement, pages. Every placement is a match of its own, with its path, its state and a `ref` that the next call takes. Upstream types into the search field of its browser. `tests/agent-views.test.ts`, `tests/mcp-agent-views.test.ts`, session `finding-and-looking` |
| `browser.show_hidden_at` | built | A read along a ray in world coordinates: everything it passes in order, with the entry and exit points, face references, thickness and whether a hit is the first, behind another or not shown; `hidden` and `only` say what counts as hidden. Nothing is shown or hidden by it. Upstream reveals what lies under the cursor. A mesh body is hit by its triangles, and its hits say so. Same tests |
| `view.frame` | built | Which way the design's front and top look, by two directions or references, checked to be square to each other; kept in the design, undone and reopened with it. Standard views, Home (including the compass's Home button), `view.apply`, screenshots and the drawing export's preview follow it; the compass's axis tips, coordinates and geometry stay on the world's axes. Left: orbiting by mouse and the gallery's pictures (`TODOS.md`). Same tests, demo `changing-the-timeline` |
| `view.normal_to` | built | A read that answers a camera for a face, edge, plane, sketch or axis, by reference: `side`, `up`, `focus`, distance or what fits. An edge or a curved face has no one normal: it asks for the side or the point, and lists what there is to choose. Upstream turns the window to the selection. Same tests |
| `view.save` | built | A named camera in the design with the revision it was saved at and, for each target, its shape and place then. `view.list` (read) says of each view `current`, `moved` (with the camera that went along), `stale` (which target is changed or missing, noticed also where area, volume and the number of edges stay) or `untied` (saved without targets); `view.apply {saved}` refuses a stale one unless told to use it. Replacing needs `replace`. `view.list` and `view.delete`, upstream's ids too, came along because a saved view needs them. Left: no folder for them in the app, no `view.rename` (`TODOS.md`). Same tests |
| `view.status_details` | built | The last 32 evaluations of `inspect.continuity` in this session by id: body, revision, tolerances, how many edges and samples, findings, and `applies`, `partly` or `outdated` for the design as it stands. A body that was built anew since counts as outdated even if it came out equal; undo brings the evaluated one back. It is the session's: a reopened design has none. Same tests |
| `inspect.curvature_map` | built | A read per face: the tightest radius hollow and bulging in mm, where it is and a radius no point of the face is below (`no_less_than_mm`); with `min_radius` a verdict (`holds`, `fails`, `unproven`) and the regions that fail, with their box and worst place. `method` says whether that stands on bounds or on places looked at. Upstream colours the faces. A mesh body is left out and named. `tests/inspect-analysis.test.ts`, `tests/bounds.test.ts`, `tests/mcp-agent-geometry.test.ts`, session `judging-a-shape` |
| `inspect.draft` | built | A read per face: the least and greatest draft in degrees with bounds, for a `pull` given as a vector, a face or an axis; `release` says whether both mould halves, or one only, take the part. Regions that fail are `steep` or `undercut`, a face that crosses the parting says so. Same tests |
| `inspect.accessibility` | built | A read per face: which places a straight tool reaches from up to 16 directions, with a tool's width (`ball` or `flat`) or none; what is out of reach is `no_room`, `blocked` (with the bodies and faces in the way) or `facing_away`, in regions. It is a measure at places: density, what was not reached and the assumptions (a straight shank as wide as the tip, no holder, machine or path) are in the answer. Same tests |
| `solid.loft.handles` | built | A read of a loft in the design or of sections not lofted yet: lines that join a place of each section to the next, by curve and fraction, the turn between sections, the direction the walls leave the ends in, in the design's space. Read off the walls the kernel makes. NuoCAD's loft takes no connectors or end conditions yet, so there are none to read: the answer and the description say so. `tests/loft-handles.test.ts`, the same MCP test and session |
| `document.certify_geometry` | built | A read, where upstream's is a switch of its kernel: what fillets, shells, thickened and offset sheets, patches and surface blends promise, or claims of the call's own (sizes may be texts or parameters), each `proven`, `disproven`, `sampled` or `indeterminate` with its bounds, method, place, tolerance and what stayed open. Proofs stand on interval bounds over the kernel's exact patches, or on the surfaces' formulas; samples never prove. With `past_edges: true` (and for feature-promised offsets), an offset claim is about the distance alone and is `proven` for flat and round faces by their formulas, or by bounds over exact patches; without it, the face must also lie over the other one (reporting `facing: {looked, past_edges}`, measured out and aside together, `disproven` if it reaches past), which is `proven` only for a flat face over a polygon without notches (with `off_at_most` covering rounding past it) and else `sampled` with `why` saying so (for round and free faces also how closely sideways was looked). `not_covered` names what the features promise and the call did not check. The section above says what a proof assumes. `tests/certify-geometry.test.ts`, `tests/bounds.test.ts`, the same MCP test and session |
| `component.edit_in_place` | built | Commands, amends and retracts run as one change in the linked design, decided on the content hash of what it says (`expected_definition`; another copy or another file is a Conflict). `{"$point"}`, `{"$direction"}` and `{"$sketch_point"}` take a place from the design that shows it, as seen from one placement. `destination` is the file, a new file or this design alone, `update` which components here follow; the answer lists both, every placement, and the impact there and here. `breaking: refuse` is the default. The change lands here first and the file is written after it: a write that fails takes the change back, a resend finishes one that was cut off. Upstream opens the component in a tab. Left: a design linked inside the linked one is edited from the design that links it. `tests/other-designs.test.ts`, `tests/mcp-other-designs.test.ts`, session `work-across-designs`, demo `edited-where-it-is-used` |
| `component.paste_from_design` | built | Chosen components (with every place, or one) and bodies of another design at its saved or a named revision. `history: steps` brings the steps with their parameters, looks, joints and poses and answers their ids there to those here; `result` brings exact shapes with where they came from. `placement: source` keeps the place in the world, `origin` puts it on `into`'s. What reaches outside the chosen component is refused by name; `notices` says what stayed behind. Upstream pastes what was copied in another window. Left: mesh bodies as a result. Same tests |
| `inspect.where_used` | built | A read over every design file below a folder that the server may read: each design that links this one, itself or through others, with the steps, components and placements, the revision of it each copy holds (`current`, `earlier`, `later`, `diverged`), cycles, the order to update in, and with `earlier` the copies its history once read. `coverage` counts the files, and names those unreadable, links not followed, links that lead nowhere and limits reached. Left: the browser app reads no folder, so its agents are refused with the reason. Same tests but the session, which has no files |
| `occurrence.drag` | built | Takes the part toward a point, by a translation or by a turn, in the world, as far as its joints, limits and the grounded parts let it, never stepping across angles that limits leave out. Answers whether it got there, what every part of its chain did, what is left in mm and degrees, and the joints, limits and parts that hold it; `exact: true` refuses anything less. Lands as one change with one undo, where upstream's moves a picture until Capture Position. `occurrence.move` and `.align` refuse what would open a joint unless `keep_joints: false` is passed; `.reparent` refuses. Left: collisions are not looked at. Needed the joint model of the section above, with `joint.create`, `.rigid_group`, `.delete`, `.list`, `.solve`. `tests/joints.test.ts`, `tests/joint-solver.test.ts`, `tests/mcp-agent-joints.test.ts`, session `parts-by-their-joints`, demo `parts-that-move` |
| `component.capture_position` | built | Keeps a named pose of a component's placements: as they stand, from transforms given, or worked out from joint values. What the joints don't allow is refused with the joints it opens. It is a step of the design, so a reopened design has it; `component.positions` (read, own) says whether each still fits and why not, `component.apply_position` and `component.delete_position` are own ids too. Upstream's keeps what a drag left. Same tests |
| `component.unlock` | built | Releases rigid joints named by id, or those at the placements given, or all of a component; the parts stay and the other joints are kept. Answers what was released, the groups that are left, each part's freedom before and after, and every place the component stands in. Same tests |
| `sketch.auto_constrain_from_datum` | built | Places the sketch from the point named. `include` chooses the kinds of constraint and `entities` what it is for. Answers for each constraint what it holds, how far the drawing was from it, the freedom it took and what moved; `conflicts` names what the drawing nearly has and the sketch can't take. `edit.try` shows all of it first. The choice is recorded and not made again on a replay. Same tests |
| `sketch.constrainer` | built | A read, where upstream's adds what it guesses: every constraint that a line or two entities could take, each tried on a copy, with its residual in mm and degrees, the freedom it would take, what would move, and the constraints in the way; ranked, each with the call that adds it. Same tests |
| `sketch.constraint.pierce` | built | A point held where a line, arc, circle, ellipse, spline, 3D curve or a straight or round edge goes through the sketch's plane, worked out exactly. With several crossings the one meant is named (`crossing` along the curve, or `near` a place); without it the call is refused and lists them, and a crossing that cannot be told from a neighbour is refused too. The choice is recorded with what it is known again by, so it stays the same one when the curve moves or is drawn the other way; a crossing that is lost, or can't be told from the others, fails the step with what there is, where upstream takes the nearest. `sketch.references` lists it (`crossing: {number, of}`). `tests/sketch-pierce.test.ts`, `tests/through-plane.test.ts`, `tests/mcp-agent-sketches.test.ts`, session `sketch-pierce`, demo `section-on-its-path`. Gap: edges that are neither straight nor round are refused |
| `sketch.fit_curves_to_section` | built | Names the body by a step that built or changed it, not by name, and takes solids and surfaces as well as meshes. A solid is cut exactly (new kernel operation `sectionPieces`), so lines, arcs and circles are the section's own and `exact`; an ellipse stays one; anything else is fitted within `tolerance` (default 0.01 mm) by as few curves as do, arcs or splines as `curves` says. A mesh is cut facet by facet and its corners are found first. Each contour answers its curves, whether it closes, `deviation_mm` measured both ways with the place, and for a mesh also how far the flat facets are. `near` takes only the contours meant; what is left out is counted. The curves are ordinary and unlinked, recorded with the step. The association: the step keeps its source, `sketch.section_deviation` (a read of our own) compares the curves as they are now with the body as it is now (within, off, missed, lost) and counts curves the sketch already had, and an amend fits again under the same ids. `tests/sketch-fit-section.test.ts`, `tests/mcp-agent-sketches.test.ts`, session `sketch-fit-section`, demo `a-shelf-around-a-post`. Gap: deviations are measured at places along the curves (to 1/64 of the tolerance), not proven between them; a round of fewer than 15 facets stays lines; no dialog in the app |
| `sketch.group.open` | built | One step instead of a mode: `edits` holds the sketch edits to make inside a group named by id, each solved before the next, with references among them (`$0.created.curves.0`). Everything outside, the group's axis included, is held where it is and checked after each edit; one that would move, change or remove it, or lose a constraint that ties the group to it, is refused with its place in the list, and nothing of the call stays. Held constraints drive again inside; a Horizontal, Vertical or angle of a turned group becomes its direction to the axis, others that no longer hold are named and refused unless `broken: "drop"`. The group then closes on its new shape under the same id. The edits run again on every replay, so parameters and earlier steps reshape it. Answers what each edit made, `added`, `removed`, `held`, `converted`, `dropped`, the freedom left inside and the largest move. `tests/sketch-group-open.test.ts`, `tests/mcp-agent-sketches.test.ts`, session `sketch-group-open`, demo `a-group-edited-in-place`. Gap: offsets, projected geometry and patterns of whole groups inside; no way to open a group in the app, which shows the step as any other |
| `sketch.loose_ends.tie` | built | Each contact is tried with the solver, on the sketch with the ties before it, and goes in only if it takes freedom, moves nothing farther than `max_move` and conflicts with nothing. The others are answered with why: asked to stay (`leave`), redundant, in conflict (with the constraints in the way) or moving too much. `within` takes ends a gap apart. Upstream ties all it finds. Same tests |
| `sketch.replace` | built | Names both sketches, any two of the design, and copies `from` once: nothing is followed. `map` says which curve, point or constraint stands for which; the rest is matched by `match`: the same place (default), the same id, or nothing. What stands for an old entity takes over its id, lines are turned so that a start stays a start, a curve between two matched points is matched too, and everything else gets fresh ids. Constraints, dimensions (with the expressions they follow), patterns, offsets, groups and construction come along; geometry linked to the design comes unlinked and is listed. `values` sets dimensions on the way. Every reference of every later feature, requirement and named dimension is looked up before and after and compared by where it is (`src/ops/agent/rebinding.ts`): the same, moved, lost, or rebound, which is a name that stands for something else though everything builds. A failure, a loss or a rebinding refuses the call by default, with the ids nothing stands for and the nearest curves of `from` that could; `breaking: "keep"` lands it and lists them. Features that are suppressed or fail already can't be compared and are listed as `unchecked`. In a sketch still being edited the comparison is made as if it were finished. An amend copies `from` as it is then, under the same ids, and makes the same comparison. `tests/sketch-replace.test.ts`, `tests/mcp-agent-sketches.test.ts`, session `sketch-replace`, demo `a-new-outline-under-a-finished-part`. Gap: a sketch of another file is pasted in first; 3D curves are refused; expressions inside the edits of a `sketch.group.open` step come as numbers; faces and edges are told apart by their centre and middle, so two that share one (a ring in a ring) count as the same place; no button in the app |
| `sketch.spline.handles` | built | A tangent handle at each fit point, added without changing the curve (they start at the natural spline's own derivatives), and a `direction` and `strength` set at the points named; the others keep their tangent. Each handle is a sketch point with a construction line, so constraints, dimensions and drags work on it, and the solver sees the same curve. The answer and `sketch.inspect` give direction, strength and curvature on both sides of every fit point, the largest move of the curve, and whether constraints kept a set from being reached. Handles follow moved fit points, amended splines, reversals, copies, mirrors and patterns; a stretch makes the curve its exact pieces. `remove: true` stands for upstream's `sketch.spline.reset_handles`. `tests/sketch-spline-handles.test.ts`, `tests/mcp-agent-sketches.test.ts`, session `sketch-spline-handles`, demo `spline-tangents`. Gap: a spline with handles can't be lifted into 3D; the app shows handles as points and has no button to add them |
| `sketch.toggle_diameter` | built | Says which it is to show (`diameter: true` or `false`), so a repeated call changes nothing and makes no step. The dimension's own step keeps its value and its expression, and the switch is a factor of 2 on it (`scaled_by`): nothing else that reads the parameter changes, where upstream rewrites the parameter and refuses when something reads it. Geometry stays to the last digit. Also a point's or a line's distance from a construction line, as the diameter of what turns about it. In the app's right-click menu too. `tests/sketch-agent-edits.test.ts`, `tests/mcp-agent-sketches.test.ts`, session `sketch-for-agents`, demo `tidying-a-sketch` |
