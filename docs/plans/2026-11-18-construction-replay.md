# Plan: construction replay, voice notes and feature demos (play a design's recorded steps back)

Written 2026-11-18 from an investigation of the code at `7f8922a` and of solidcraft at
`122f11357011` (the pin). Status: steps 1 to 4 built 2026-11-18, step 4's follow-ups included (see "Built"), and voice notes on top (see "Voice notes"). It is NuoCAD's own feature, not a port
unit: only step 1 touches ledger rows (`file.save`, `file.new`). It sits beside milestone 4
("Files and views") of the porting guide's roadmap (§16), because saving and opening a project is
its first step, and it serves milestone 5 ("Human testing") by turning every hand session into a
test. Its next part, feature demos (one scripted demo per feature group, played from a gallery and handed over as an
editable design), is planned below in "Feature demos" (2026-12-13; D1, the demo corpus, D2, the generated track and
the caption card, D3, the gallery, D4, Take over, and D5, the other demos, built).

Links that open and play a demo or any other design from NuoCAD's address: [2026-12-27-design-links.md](2026-12-27-design-links.md)
(built 2026-12-27).

## Where it came from (owner, 2026-11-18)

Two requests, made in Conductor workspaces whose chats survive only as Claude Code session logs (Conductor no longer
lists the repository); quoted here so the plan keeps them:

- **The replay** (workspace kathmandu, 10:41): "I want to be able to record all construction actions and replay them.
  Not by simulating mouse clicks and keystrokes, but to replay them as logical steps. Either as fast as possible for
  testing if the same series of logical construction steps still produces the same result, or with recorded timecodes
  from a user session to replay it in realtime, or make every action equally time spaced for a nice demo of
  construction that was done by hand, but is replayed in a human consumable speed without all the waiting of the
  original construction actions." Later in the same chat: the session track as a sidecar, the zip as the file format,
  re-deciding replay built later, selection and Measure allowed during a replay (the decisions below).
- **The voice notes** (workspace hangzhou, 15:59): "I want to be able to add audio recordings to the history.
  Configurable keyboard and mouse keys for either hold to speak, or record on/off, and an SDK add function for an audio
  asset, saved with the other assets in the zip file. Then the history replay has an option to also replay audio. Used
  to comment what one has done, also to record tutorials. When replaying construction with audio, the steps have to
  last at least the duration of the step's audio, else the replay would cut the audio off when too fast." Built as
  "Voice notes" below (PR #17).

## What it is

Play back how a design was built, as the logical steps the author took (create a sketch, draw a
rectangle, extrude, fillet, undo), never as mouse clicks and keystrokes. Three ways to pace it:

| Mode | Delay between steps | For |
|---|---|---|
| As fast as possible | none | a test: does this recorded session still build the same result |
| Recorded time | the gap between the steps' timestamps, times a speed factor | watching a session as it happened |
| Evenly spaced | a fixed interval, counted from when the step is drawn | a demo of hand work without the waiting |

## What exists today

- **The document is the recording.** Every committed mutation appends one entry to an append-only log
  (`src/log/document.ts`): `op`, `amend`, `retract`, `resolution`, or `head` (undo and redo). Each
  carries the author's `intent` and an ISO timestamp `at`.
- **The granularity is already logical.** A sketch drag previews on every pointer move and writes one
  `sketch.drag` entry on release; a refused call writes nothing; undone dead ends stay in the log as
  side branches.
- **Geometry replay exists.** `Replayer` (`src/ops/replay.ts`) rebuilds the design from the log on every
  mutation, memoised per step, so stepping forwards and backwards through a log is cheap while the memo
  is warm.

Missing:

- **No way out or in.** `DesignOps.entries()` (`src/ops/cadops.ts`) is used by tests only; the runtime
  protocol (`src/runtime/protocol.ts`) has no request for the log; there is no serialiser, loader, save
  or open. The log lives in the worker's memory and is gone on reload.
- **No player.** Nothing shows a log prefix other than the whole document.
- **Stamps a test cannot fix.** `now()` (`cadops.ts`) and `mintStepId()` (`document.ts`) read the clock
  and `Math.random` directly, so a script that builds a design twice gets two different logs.
- **View state is not recorded,** by design (`docs/solidcraft-porting-guide.md` §3: selection is UI
  state, not log state): camera, selection, active tool, open dialog, refused attempts.

## Decisions (owner, 2026-11-18)

1. **File format: a zip.** It holds the log, one sidecar per recorded session (decision 4), and other
   assets later (reference images behind sketches, textures for renderings). The container is its own
   item in `TODOS.md` ("The project file: a zip of the log and its assets") and is built in step 1 here.
2. **Replay appends the recorded entries as they are.** Each entry keeps what its step decided when it
   landed (the ids a sketch edit gave, what it snapped to, the regions an extrude took), so this replay
   tests the kernel, the solver and the replayer. The other semantics, re-issuing each entry as a fresh
   call so that snapping, inference and id assignment are decided again, is built later ("Not in this
   plan").
3. **A replay is view-only.** While one runs, the camera, selection, hover and Measure work; everything
   that changes the construction is locked.
4. **The session track is a sidecar file,** not entries in the log. A camera move in the log would
   advance the revision counter other writers check against, and would make a regression replay depend
   on how someone orbited. Several sidecars may belong to one design (two people's sessions, or a camera
   path authored afterwards).

## Open, with a recommendation each

- **What "the same result" means.** Recommended: a fingerprint per entry, stored as a golden file beside
  the recording and compared with tolerances: each step's status, each body's volume, area, bounding box,
  face and edge counts (`Measures`, `src/kernel/types.ts`), each sketch's point and curve ids and degrees
  of freedom, and the open conflicts' keys.
- **Which history the player offers.** Recommended: two. *Everything* (every entry in the order it was
  appended, so an undo is seen as an undo) and *the path* (only the entries the final design is built
  from). A third, the final steps with their later edits folded in ("how you would build it knowing the
  end"), is left out until someone wants it.
- **Where the playback controls go.** The timeline's four buttons (`src/ui/shell/Timeline.tsx`)
  are upstream's history-marker buttons and belong to the history marker (`timeline.rollback`, built 2027-01-02), which changes where new
  features are inserted. Recommended: a replay bar of its own (play, pause, step, scrubber, mode, speed),
  shown in place of the timeline while a replay runs, and the marker buttons left for the marker.
- **Where the log's header lives.** `docs/design.md` "Log schema versioning" proposes entry 0 as a
  header (schema number, required op namespaces, tolerances). Recommended: keep it there, as the first
  line of the log, so a bare log file describes itself; the zip's manifest carries only the container's
  version.
- **A zip library.** None is installed. Recommended: `fflate`, pinned in `bun.lock`; check its licence
  into `NOTICE` with the install.
- **The project file's extension.** Not chosen.

## Design

### The project file

```
manifest.json                 {"format": "nuocad-project/1"}
log.jsonl                     line 1 the header, then one log record per line
assets/<sha256>.<ext>         binaries, named by content hash, referenced from log entries or audio.jsonl
sessions/<id>.jsonl           session tracks (step 4)
audio.jsonl                   the voice notes' index ("Voice notes", below)
evidence.jsonl                export evidence records (added 2026-12-16, below)
results.json                  optional saved body measures or exact shapes (`file.save` with `results`)
```

`results.json` is written when `file.save` is called with `results: "measures"` or `"shapes"` (`src/ops/agent/saved.ts`).
It holds `format` (`"nuocad-results/1"`), optional `nuocad` (the version), `with_shapes` (`boolean`), `revision`,
`history` (a SHA-256 fingerprint of the design's path), `failed` (failed steps), and `bodies` (each with `maker`, `body`,
`component`, `step`, `measures`, and optionally `shape`). Like `evidence.jsonl`, it is not part of the log and does not
advance the revision; `timeline.compare_saved` and `timeline.use_rebuilt` read it back.

`evidence.jsonl` records what was exported from the design (`src/project/evidence.ts`): line 1
`{"kind":"evidence","schema":1}`, then one export per line with the command, its parameters, the log revision it
read, and each file written with its name, size and SHA-256 (an archive lists its members' hashes too). Like the
voice notes it is not part of the log, so recording an export does not advance the revision; like the log it is
append-only. Every export adds a record when its file is saved (STL, 3MF and DXF today); `bun scripts/project.ts evidence
<file.nuocad> [<exported file>...]` lists the records, or names the record and revision an exported file came from.

A log record is `LogEntry` as the code holds it: `index`, `parent`, `revision`, `entry`. Loading appends
the entries in order to a fresh `DocumentLog`, which computes index, parent and revision again; the loader
compares them with the recorded ones, so a missing or reordered line is found. A reader keeps files it does
not know and writes them back. Bounds and refusals follow upstream's container
(`docs/design-container.md` at the pin): at most 10,000 entries, 256 MiB per part, 512 MiB expanded in
total; ZIP64, path traversal, duplicate names and a hash that does not match are refused; nothing is
extracted to disk.

### Replay

`replayLog(entries, upTo)` builds a `DocumentLog` from the first `upTo` entries, folds it and runs the
`Replayer`. It never touches the open document: this is what `DesignOps.preview()` already does with a
copy of the log. One `Replayer` serves every prefix, so its memo makes a step forwards or backwards cost
one step, not the path (the memo keeps 200 entries the latest replay did not use).

The steps that record no decision (trim, break, extend, the sketch fillet and chamfers, the rounded
rectangle, a drag without a snap) are decided on every replay already, so this replay does test them.

### Pacing

A pure function from the entries' `at` stamps and the mode to a list of start times, apart from the code
that applies a step, so it is tested without a kernel. *Recorded time* schedules against the recording's
own clock (start of step k = start + (`at[k]` − `at[0]`) / speed), so a slow rebuild delays one step and
is not added to every later one; an option caps idle gaps (a coffee break plays as two seconds).
*Evenly spaced* starts its interval when the step's snapshot has been drawn.

### The view-only lock

About thirty UI call sites reach the runtime through three store methods (`mutate`, `requestPreview`,
`dryRun` in `src/ui/store.ts`). While a replay runs they refuse, `disabledReason()`
(`src/ui/actions.ts`) answers "a replay is running" for every command, and the worker refuses `mutate`
between the replay's begin and end as a second gate. The camera lives in its own controller
(`src/ui/viewport/camera.ts`), outside the store and the runtime, so it needs no change. Selection and
hover are UI state over the shown snapshot. Measure today reads the open document
(`CadRuntime.answer`, `measure`); during a replay it must read the prefix being shown.

### The session track

One line per event, keyed by the log revision it happened at: the camera at each commit and where an
orbit stopped, the viewport size, selection, active tool and tab, an open dialog's field values, the
pointer at each click in model coordinates, a drag's path, attempts that never landed (refused calls,
cancelled dialogs, Measure reads), display settings (hidden bodies, origin, theme, snap). Its header names
the log and the revision range it belongs to, so it is refused against another log. Deleting it loses
nothing about the design.

## Steps, in order

Each step lands with its tests and ends with something a person can try.

1. **The log out and in.**
   - A serialiser and a loader for the log. The loader is the open item "A log loader that checks what it
     loads" (`TODOS.md`): a `head` entry's target within `-1 <= to < index`, `parent < index`, `path()`
     throwing on a cycle, a trailing partial line dropped, and the two refusals `docs/design.md` names (a
     schema newer than the code, a command the code does not know).
   - The project zip, reader and writer, with the bounds above.
   - The clock and the id minter passed into `DesignOps` (defaults as today), so a test builds the same
     log twice.
   - Runtime protocol: a request that returns the log and one that replaces the document with a loaded
     one (a fresh `DesignOps` on the same kernel and solver).
   - Redo from the log's `head` entries instead of the in-memory stack (the open item "get_state payload
     and redo from the log", its second half), so a loaded document redoes what the saved one could.
   - UI: Save, Open and New in the app bar. `file.save` and `file.new` get their ledger rows with the
     decisions in `notes`; upstream has no `file.open` command in NuoCAD's scope, so Open is NuoCAD's own.
   - Tests: a round trip (build, save, load, same fingerprint, same log); each loader refusal as a negative
     fixture with its error code; a hostile zip (traversal, wrong hash, too many entries).
   - *Decide first:* the header's place, the zip library and the extension (above).
2. **The headless replayer, as a test lane.**
   - `replayLog` and the fingerprint.
   - A corpus under `tests/sessions/`: each session a project file and its golden fingerprints, the first
     one made by hand in the app (the plate with rounded corners). `tests/sessions.test.ts` replays every
     session entry by entry and compares; `scripts/test.sh` runs it with vitest.
   - A script that writes a session's golden, run on purpose and reviewed like any fixture change.
   - A failure names the first entry whose fingerprint differs, with its `intent` and what moved.
   - *Decide first:* the fingerprint's contents and tolerances (above).
3. **The player in the app.**
   - Replay requests in the protocol: begin (the open document's log, or a project file opened for
     watching without replacing the document), show a prefix, end. The answer has the shape of a snapshot.
   - The replay bar, the three pacing modes, a speed factor, step forwards and back, a scrubber, Esc ends.
   - The two histories (everything, the path).
   - The lock, and Measure on the shown prefix.
   - Each step's `intent` shown as it plays.
   - Tests: the scheduler as a pure function; the lock in `tests/ui.test.ts` (every mutating entry point
     refused, camera and selection free); stepping there and back gives the same snapshot.
   - *Decide first:* the place of the controls (above).
4. **The session track and how it looks.**
   - The recorder in the UI and the sidecar in the zip.
   - The player follows the recorded camera; a viewport gesture detaches it and "follow recording" attaches
     it again; recorded dialogs and tool changes are shown; a drawn pointer moves to each pick.
   - Then, each on its own: an extrude or fillet that grows through the preview path, a camera that turns to
     each new feature when no camera was recorded, export as a video.

## Done when

- A design made by hand in the app is saved, the page reloaded, the file opened, and the design, its
  timeline, undo and redo are as they were.
- `scripts/test.sh` replays every recorded session and fails, naming the entry, when one builds something
  else.
- A person opens a recording, plays it in each of the three modes, orbits and measures while it runs, and
  cannot change it.

## Risks

- **A contract break changes how an old log builds.** `docs/cad-api.md` §9 lists five so far (a symmetric
  extrude's distance became the total thickness, for one). The corpus will fail on the next one, which is
  its purpose; each break then needs a decision: a checked `log → log` migration (`docs/design.md` "Log
  schema versioning") or new recordings. Until a schema number exists, every recording carries the commit
  it was made at.
- **Per-entry replay is quadratic in the walk.** Each prefix folds and walks its whole path; the memo keeps
  the kernel and solver calls down, not the walk (`TODOS.md` "Incremental replay"). Measure the corpus lane
  on a long session before adding many.
- **The memo is bounded.** Scrubbing far back in a session longer than the memo holds rebuilds from the
  start. Acceptable for now; a keyframe every n entries is the fix if it shows.
- **A recording holds when and how someone worked.** Timestamps and, with a session track, every hesitation.
  Nothing leaves the machine unless the file is shared; say so in the UI where a recording is exported.

## Not in this plan

- **Live collaboration:** several people editing the same model at once, with an audio discussion recorded beside the
  log (see "Voice notes" below).
- **Speech that builds the model:** a spoken request forwarded to an AI agent that makes the step (see "Voice notes").
- **Re-deciding replay** (decision 2): each entry issued again as the call that made it, with its recorded
  decisions dropped and its step id kept (`appendOp` takes one already), compared against the appended
  replay's fingerprints. It is what would show a port iteration changing snapping or id assignment. It needs
  redo from the log (step 1) and "One operationId per user action" (`TODOS.md`).
- **Autosave and crash recovery:** built 2026-12-30 as a copy of the unsaved design in IndexedDB, written shortly after
  each change ([file storage plan](2026-12-21-file-storage.md), 2.7). The zip stays the save and export form. The copy
  does not hold the session track of the current sitting.
- **Rolling the history marker** (`timeline.rollback`): built 2027-01-02
  ([agent command interfaces](2027-01-01-agent-command-interfaces.md), "Rolling the history back in the app"). It changes where new
  features go; a replay does not.
- **Branch from a replay point** into a variant (`docs/design.md` "Variants"): the log is a tree already, the
  `branch` entry and its UI are not built.

## What solidcraft has

No single feature; four pieces, each a part of this:

| Upstream | What it does | Against this plan |
|---|---|---|
| `timeline.export_script`, `solidcraft-cli script` | writes the final feature list as a script that `run` replays into the same design | derived from the result: no undo history, no order of actions, no times |
| the crash journal, `solidcraft-cli crashes replay` | journals each command since the last autosave, replays it and compares the panic signature | a logical recording, capped at 512 KB and used only to reproduce a crash |
| `timeline.play` | rolls the history marker forward with half a second per rebuilt feature | the evenly spaced mode, over features instead of actions |
| the agent cursor | a marked pointer glides to the button and the picks before an agent's command runs | the drawn pointer of step 4 |

Upstream's undo is whole-document snapshots, so its document cannot replay a session. NuoCAD's can, because
its document is the log.

## Built (2026-11-18)

The open questions above were settled on their recommendations: the header is line 1 of `log.jsonl`
(`src/log/file.ts`, schema 1); `fflate` 0.8.2 inflates and writes the zip; the extension is `.nuocad` (one
constant, `PROJECT_EXTENSION`); the fingerprint is the recommended one (`src/ops/player.ts`, tolerances 1e-6
relative for volume and area, 1e-4 mm for a bounding box); the player offers both histories; the controls are a
replay bar in place of the timeline (`src/ui/shell/ReplayBar.tsx`).

- Step 1: `src/log/file.ts`, `src/project/container.ts`, `src/ui/file.ts`, the runtime's `log`, `open` and `new`
  requests, redo from the log, `OpsOptions` (clock, randomness, a shared replayer).
- Step 2: `src/ops/player.ts` (`LogPlayer`, `historyOf`, `fingerprint`, golden files), `scripts/project.ts`
  (`check`, `golden`, `replay`, `record`), the corpus under `tests/sessions/` with `tests/sessions.test.ts`.
  Since 2026-12-27 the fingerprint also records construction geometry when present (`construction`). Replay compares
  positions and origins to 1e-4 mm. It compares each component of the axis direction, plane normal and plane x
  direction to 1e-6.
  Beyond the plan, at the owner's request (generic tests for every change): every recording also gets file,
  backwards, cold, path, undo/redo, runtime and re-record checks; scripted sessions are written from calls files
  (`src/runtime/record.ts`); a coverage gate fails when an implemented command is in no recording; AGENTS.md asks
  for a session with every new or changed command.
- Step 3: the runtime's `replay.begin`, `replay.show`, `replay.end`; `src/ui/pacing.ts` (the three modes),
  `src/ui/replay.ts`, the replay bar, File › Replay Construction and Watch Recording…, the lock in the store and in
  the worker, Measure on the prefix shown, Esc ends.
- Step 4, its core: `src/ui/track.ts` records the camera (at each commit and where a move stopped), viewport size,
  selection, tool, tab, dialog, display settings and refusals, keyed by revision; Save writes it as
  `sessions/<id>.jsonl` (one per sitting, earlier sittings kept); a track is refused against another log. The player
  merges a design's tracks, follows the recorded camera and selection (and, since 2026-11-23, the display settings but the theme and snapping, the person's own coming back when the replay ends), shows the tool or dialog that came next, lets
  go when the person moves the view, and Follow recording takes it again. The recorder also keeps each click and
  drag in model coordinates (on the open sketch's plane, else on the plane through the camera's target), and the
  replay draws a pointer gliding to each pick and tracing each drag (`src/ui/viewport/ReplayOverlay.tsx`), with a card
  naming the dialog a step was made with and its field values. Since 2026-12-27 a track also holds the Section Analysis on
  show, and the replay cuts the view with it (`2026-12-27-section-view.md`).
- Step 4's follow-ups: an extrude or fillet grows to its size before it lands (the runtime's `replay.grow`, a preview
  at a fraction of its distance or radius over the design before it); with no camera recorded the view turns onto a
  sketch that opens, back when it ends (2026-12-27) and onto the bodies a step makes or changes; Export Video plays the replay from the start and
  records the viewport, the pointer and the captions as WebM, or MP4 where the browser records no WebM (`src/ui/video.ts`,
  MediaRecorder, at most 1920 px wide and 30 minutes long).
- After review: Open and Watch Recording read the file in a worker (`src/project/worker.ts`), and on the page
  where no worker starts; Save says when the file carries the sitting's session track, and File › Save a Copy Without
  Sessions… writes a copy with the same log and no `sessions/` files, for sharing; the messages of the file commands
  and of a replay that would not begin stay out of the track (they can name other files); Export Video says the video
  stays on this machine until it is shared (the last risk above); a project entry named `__proto__` is refused.

## Feature demos (planned 2026-12-13; D1 to D5 built)

**What, and why.** For every feature group (sketch drawing, constraints and dimensions, sketch modify, offset and
patterns, curves, reference geometry, solid features, booleans, history) one **demo**: a short, clean construction of a
sensible part that uses the group's commands. A person picks it from a gallery, watches it build step by step with the
paces, the view-only lock and the voice notes above (the camera free to orbit while it runs), and when it ends, or at
any step they press **Take over**, the design becomes theirs to edit, with its history. Every demo is also a test: it
goes through the checks of `tests/sessions.test.ts` (step 2) on every change, so a demo that no longer builds what it
showed fails CI. It serves milestone 5 ("Human testing"): a person learns each feature group from a demo and tries it
on the result at once. Written from the code at `a734ba4` (#45, booleans, merged).

### Demos: decisions (owner, 2026-12-13)

1. **Demos are their own corpus, `demos/`,** not the recordings in `tests/sessions/`. Those are regression tests,
   full of refused calls, undo dead ends and edge cases, and stay as they are; a demo shows only what works.
2. **A demo is scripted:** a calls file (the format `tests/sessions/README.md` describes) with a caption per step, from
   which the project file, its golden file and a session track are recorded. Re-recording after a port iteration is
   one command, as for the sessions.
3. **The end of a demo is an editable copy with its history:** the design opens as an unsaved, untitled design; undo
   goes back through the demo's steps; Save never writes over the bundled demo. **Take over** does the same at the step
   shown, mid-replay.
4. **Planned in this file,** as the next part of the construction replay, before any code.

### Demos: what is missing

Everything above is built; what a demo needs beyond it:

- **No recording has a session track.** Every `.nuocad` under `tests/sessions/` holds only `manifest.json` and
  `log.jsonl`, `plate` included: a calls file records no pointer, tool or dialog, so their replay shows geometry
  appearing and nothing of how it was made.
- **Nothing hands a watched design over.** File › Watch Recording… replays a file without replacing the open design;
  Esc returns to the person's own design, and the watched one is gone.
- **Nowhere to find demos** in the app.
- **No caption beyond the `intent`,** which the replay bar shows as `<command>: <intent>`, one line.

### Demos: design

#### The demo files

```
demos/
  README.md                       how to write and record one; the table of demos and the commands each covers
  sketch-basics.calls.json        the script: title, group, description, calls
  sketch-basics.nuocad            recorded: manifest, log.jsonl, sessions/demo.jsonl (generated), audio.jsonl (optional)
  sketch-basics.golden.json       recorded: the design after every entry
```

The calls file gains three header fields beside `description`: `title` (the gallery's name, "Sketch basics"),
`group` (the feature group, for ordering) and `order`. Each call gains an optional `say`: a sentence or two explaining
the step, shown as a caption card over the viewport while the step plays (the `intent` stays the short line in the
replay bar). A demo has no `refused` calls and no reads (an export or a query, which a session's calls file may hold
between its calls); the recorder rejects either in `demos/`.

`bun scripts/project.ts record demos/<name>.calls.json` records it as it does a session, and also writes the generated
track (below). Recording again keeps the project's `audio.jsonl` and its assets when every note's revision still
exists in the new log and the entries up to it are unchanged; otherwise it refuses and names the notes to re-place, so
narration recorded by hand is never dropped without a word.

#### The generated track

A track made from the calls, so a scripted demo shows the pointer, the tool and the dialog as a hand recording does.
Per call, at the revision before it lands: a `tool` event (the toolbar tool that sends the command;
`src/ui/commands.ts` lists them), a `dialog` event for a command that has a dialog, holding the `Dialog` state the UI
would have had when it sent the call (a new mapping from a call's values per dialog kind: Create Sketch, Extrude,
Fillet, Combine, Sketch Pattern, Offset, Redefine Sketch Plane, Intersect; `dialogFields` in `track.ts` then shows it
on the replay card as it shows a recorded one), and `click` events at the call's picks: sketch points mapped through
the sketch's frame into model coordinates, a face or edge pick at its centre. No `camera` events: the replay's own
"turn to the new feature" frames each step, and the viewer orbits freely. The track is deterministic, so the test
generates it again and compares it with the stored one.

#### The gallery

**Help › Demos…** (beside About NuoCAD) opens a dialog listing the demos by group: title, description, the number of
steps and the commands it shows. The empty design's viewport shows a link to it too. The demo files are bundled with
the app (`import.meta.glob("../../demos/*.nuocad", { query: "?url" })`, fetched when picked), not with the library
build.

Picking one starts the replay as Watch Recording does (`startReplay({ text, source, tracks, project })`), with the
demo's own pace: evenly spaced, about 1.5 s a step plus the pointer's glide, slower when a step has notes. The person's
own pace setting is put back when the demo ends.

#### The hand-over

When the replay reaches its last entry, the replay bar shows **Take over** and **Watch again**; Take over is also there
during the replay, at the entry shown. Take over:

1. ends the replay;
2. asks before dropping unsaved changes to the open design, as Open does (`dropChanges`);
3. opens the log truncated after the entry shown (`replaceDocument({ kind: "open", log })`), so the design is what was
   on the screen and every entry before it is history that undo walks back through;
4. names the design `<title> (from demo)`, with no file handle, so Save asks where to write, and counts it as saved at
   that revision, so leaving an untouched demo does not ask;
5. keeps the demo's voice notes up to that revision and its track, so Replay Construction of the copy still narrates.

The entries after the one shown are not kept as redo: the shown entry may lie on a branch the rest of the log undoes,
and a later entry may need what was undone. "Branch from a replay point" stays out ("Not in this plan" above).

#### The checks

- `tests/sessions-recorded.ts` takes its recordings from `tests/sessions/` and `demos/`, so every demo gets the golden,
  file, backwards, cold, path, undo/redo, reopen (finish each sketch again unchanged), runtime and re-record checks.
- Demo-only checks: no `refused` call and no failed step; the generated track re-generates the same; for a few
  positions (first step, middle, last) the hand-over's truncated log opens to the fingerprint the replay showed there.
- A demo coverage gate beside the sessions' one: every command the toolbar offers appears in some demo, less a listed
  set that may only shrink (reads such as `sketch.inspect`, `sketch.solve` and `inspect.measure`; file actions such
  as `sketch.export_dxf`).
- A UI test: open the gallery, play a demo as fast as possible, orbit during it (the camera detaches, the replay goes
  on), Take over at the end, then edit and undo.

#### The demos

A first cut; `demos/README.md` keeps the real table. Each builds one part a person would recognise and ends with a
solid where the group allows.

| Demo | Group | Shows |
|---|---|---|
| `sketch-basics` | sketch drawing | create, every line, rectangle, circle, arc, polygon and slot tool, point, finish, extrude |
| `constraints` | constraints and dimensions | every constraint, dimension with its orientation, driven toggle, construction, AutoConstrain, a drag, a dimensioned draw |
| `sketch-modify` | sketch modify | trim and trim along a path, break, extend, sketch fillet, the three chamfers, rounded rectangle, mirror, move, delete |
| `offset-patterns` | offset and patterns | an offset ring, a bolt circle, a grid, each following an amended dimension |
| `curves` | curves | fit and control point splines, ellipse, tangent arc, curvature |
| `reference-geometry` | reference geometry | a sketch on a face, project, intersect, include 3D geometry, break link, redefine plane |
| `solid-features` | solid features | extrude (distance, symmetric), solid fillet, Edit Feature and Edit Sketch amending the part |
| `booleans` | booleans | combine, extrude join, cut and intersect |
| `history` | history | undo, redo, an amend and a retract, the timeline after each |

### Demos: open, with a recommendation each

- **Who writes the `say` captions, and in whose voice.** Recommended: written with the demo, plain and short, one
  idea per step; spoken narration recorded by the owner over Replay Construction later, kept on re-record as above.
  Text to speech through `addAudio` (the seam the voice-notes section names) is not in this plan.
- **Demos in the library build** (`src/lib/`, for an embedding app such as Wingwright Studio). Recommended: app only for
  now; a `mount` option that adds an embedder's own demo list later. Studio plans nothing like it (checked 2026-12-13:
  every branch's docs and the gstack design records), and its `DESIGN.md` rules out "an onboarding tour or coach marks"
  ("the first-run welcome is the onboarding"), so the gallery must stay out of an embedder's shell unless it asks for
  it. Studio's nearest piece is `assets/model-construction.html`, a static illustrated walkthrough of its airplane
  model with interactive 3D, linked from its README and the app.
- **A new command and its demo.** Recommended: add to `AGENTS.md` "Testing" that a new user-facing command lands with a
  demo that uses it, or with its calls added to the demo of its group, as it lands with a recorded session today; the
  demo coverage gate enforces it. This changes how every port iteration works, so it waits for the owner's word.
- **The demo pace.** Recommended: evenly spaced at about 1.5 s per step by default, changeable in the replay bar like
  any replay; a demo does not carry a pace of its own.

### Demos: steps, in order

Numbered D1 to D5 so they are not confused with steps 1 to 4 above. Each lands with its tests and ends with
something a person can try.

- **D1. The demo corpus.** `demos/` and its README; the calls file's `title`, `group`, `order` and `say`; the recorder's
   rule against `refused`; `tests/sessions.test.ts` over both folders plus the demo-only checks; the first demo,
   `sketch-basics`. Try it: File › Watch Recording… on `demos/sketch-basics.nuocad`. **Built 2026-12-13:** a demo
   also captions every call (`say` is required, not optional), the recorder and `demoProblem`
   (`src/runtime/record.ts`) refuse an unfit one, and `demos/README.md` holds the table the test checks.
- **D2. The generated track.** Tool, dialog and click events from the calls, written by `record`, re-generated by the
   test; the `say` caption card in the replay overlay. Try it: the same demo now shows the pointer, the tool and
   the dialog cards. **Built 2026-12-13:** `src/runtime/demo-track.ts` makes the track (`sessions/demo.jsonl`), with a
   new `caption` event per call carrying its `say`; the tool is the sketch command's own id; dialogs for Create
   Sketch, Extrude, Fillet and Combine only (the demos' calls; the other dialogs follow with the demos that use them,
   D5); clicks at every point a sketch command places plus one for a typed radius or slot width; no face or edge
   clicks yet. **Completed 2026-12-14** (owner, at ship: build both before shipping): dialogs for Sketch Pattern,
   Offset, Intersect and Redefine Sketch Plane too, and a click at every pick in the model (`picksOf`): a face at its
   centre, an edge at its midpoint, a body at the middle of its bounds, an extrude's region at its point, for a sketch
   on a face, Project, Intersect, an extrude's regions and targets, a fillet's edges (matched through a combine that
   renamed them) and a combine's bodies. The caption card sits at the top centre of the viewport and in the video export. The track file's
   UI-free half moved to `src/project/track-file.ts` so the script can write it. Re-recording keeps the voice notes
   only when the log comes out byte for byte the same, and otherwise refuses with `E_AUDIO` (simpler than the
   per-note rule above; enough until a demo has notes).
- **D3. The gallery.** Help › Demos…, the bundled files, the demo pace, the empty design's link. Try it: pick a demo
   from the gallery and orbit while it plays. **Built 2026-12-14:** `src/ui/demoCatalog.ts` bundles `demos/` (the
   calls files for the list, each project as an asset URL; one as small as `sketch-basics` is inlined) and is
   imported only by the app's `main.tsx`, which hands the list to `src/ui/demos.ts` (`setDemoCatalog`), so the
   library build has no gallery and an embedding app sees no Help › Demos… and no link; this settles the open point
   on the library build as recommended, without a `mount` option yet. The window
   (`src/ui/dialogs/DemosWindow.tsx`) is modal as Preferences is (the file keys and the voice note key step aside,
   Esc closes it, an open menu closes). The demo pace is evenly spaced at 1.5 s with growing features and voice
   notes (`DEMO_PACE`); the person's own pace comes back when the demo's replay ends, however it ends. The link,
   "New to NuoCAD? Watch a demo", shows while the design has no step and nothing is under way (at the top of the
   viewport, clear of the navigation bar). **Changed 2026-12-14 (owner):** the window is a large modal with the demos
   as cards in a grid by group, each led by a picture of the finished part. `record` draws the picture
   (`demos/<name>.png`, `src/runtime/thumbnail.ts`): the display meshes the viewport draws, from the home view, in the
   theme's body and edge colours on a transparent background, by a small software renderer, so no browser is needed;
   the sessions lane draws it again and fails when more than 0.5 % of the pixels moved.
- **D4. The hand-over.** Take over and Watch again in the replay bar, the truncated open, the name and saved state, the
   notes and track carried over, the UI test. Try it: take over mid-demo, change a dimension, undo back to the start.
   **Built 2026-12-14**, in a banner rather than the replay bar (owner: "the information that we are running a demo
   should be more prominent and there should be a prominent stop button"): while a demo plays, a banner across the
   top of the viewport names it and its step and holds one large Stop button (Space too). Stopped, it offers Resume
   and **Continue from here myself** (Take over at the step shown, after which the demo cannot be resumed); at the end,
   **Take over the design** and **Watch again**; × or Esc leaves the demo. The step's caption moves under the banner.
   Take over follows the hand-over above: it asks before dropping the person's unsaved changes (a no leaves the demo
   where it stood), opens the project cut at the step shown (`src/project/handover.ts`: the log's entries up to it,
   each session track ending there without the next step's caption, tool or picks, the voice notes and, since
   2026-12-16, the export records (`evidence.jsonl`) at or before it),
   named `<title> (from demo)` with no file, counted as saved. With the replay showing the final path it is refused:
   the log cut there can hold entries the path left out. `tests/handover.test.ts` opens every demo cut at its first,
   middle and last step to the golden design there; `tests/demos.test.ts` drives the banner in the mounted app.
- **D5. The other demos** from the table, the demo coverage gate, and (if the owner agrees) the `AGENTS.md` rule.
   **Built 2026-12-14**, ahead of D4 at the owner's word ("a handful of demos", several groups combined into one):
   six demos instead of the table's nine, `demos/README.md` lists them (sketch basics; shapes and curves; constraints
   and dimensions; sketch editing, which takes in offset and patterns; solid modeling, which takes in booleans and
   history; sketching on a part). The coverage gate counts every command that changes a design, also one the log names otherwise (Paste New,
   Decal; since 2026-12-29, by the demos' scripts), and the op, amend and head entries, with a `DEMO_UNCOVERED` list that may only
   shrink; empty when D5 landed, it holds since 2027-01-01 only
   `appearance.paste`, with its reason there (`TODOS.md`, "Feature demos"). The corpus has grown to fifty-six demos (`demos/README.md`). Each demo is the owner's
   "visual snapshot" test as well: the sessions lane replays it as fast as possible without the UI and compares its
   picture of the finished part with the stored one. A demo must record
   the same log under Bun (the CLI) and Node (vitest): a solve left near a borderline rank did not (the constraints
   demo, rewritten). The `AGENTS.md` rule still waits for the owner.

### Demos: done when

- Every demo in `demos/` plays from Help › Demos… with the pointer, the tool, the dialog card and its caption, the
  viewport orbits during it, and Take over at its end or mid-replay gives an editable design whose undo walks back
  through the demo.
- `scripts/test.sh --all` runs every demo through the sessions' checks and the demo-only ones, and the demo coverage
  gate lists only the agreed exceptions.

### Demos: not in this plan

- **The interactive tutorial** (a step played, the learner does the next, their entry checked against the recorded
  one): "What else the recording is good for" below, built on these demos later.
- **Build instructions** generated from the captions and a picture per step.
- **Text to speech** for the captions.
- **Keeping the rest of the demo as redo** after Take over, and branching a variant from a replay point.

### Demos: effort

D1: CC M. D2: CC M. D3: CC S. D4: CC M. D5: CC L (nine demos to script and caption; human review
of each as a viewer).

## What else the recording is good for

Kept here so the ideas are not lost; none is planned unless it names its plan.

- **Testing:** a "copy session" button that makes a bug report one file, and a shrinker that cuts a failing
  log to the smallest one that still fails; the same recording through two kernels or two solvers; per-step
  timings from real sessions as a benchmark; recorded parameters perturbed as a fuzzer that expects typed
  errors; a migrated log checked against its fingerprint.
- **Product:** one demo per feature group, watched from a gallery and then taken over as an editable design
  (planned 2026-12-13: "Feature demos" above); a tutorial that plays a step, waits for the learner to do the next, and checks their entry
  against the recorded one; build instructions made of the `intent` sentences and a picture per step, drawn
  again later at any size or theme; a recorded span turned into a macro by lifting its numbers into
  parameters; a session exported as TypeScript, batch JSON or an MCP transcript (the three surfaces of
  `docs/cad-api.md` §8); a second client that watches a session live; "why is this fillet 5 mm" answered by
  intent and time.
- **Presentation:** a recorded session shown translucent over one being built; playback in reverse.
- **For agents, after the human app:** an agent's session replayed at human speed with the model's thinking
  time taken out; an agent given only the intent sentences, its geometry compared with the recording;
  hesitation and undo rate per command as a usability measure.

## Voice notes (built 2026-11-18, at the owner's request)

Spoken comments on what was done, or a tutorial's narration, recorded with the design and played by its replay.

- **Where a note lives.** Like the session track, never in the log (a log entry would advance the revision other writers
  check). Each clip is an asset, `assets/<sha256>.<ext>`, and `audio.jsonl` in the project lists them: a header line
  (`{"kind":"audio","schema":1}`), then one clip per line with its id, revision, start time, duration, asset and MIME
  type. `src/project/audio.ts` reads it defensively (a bad line, a missing asset or a revision past the log is skipped
  with a warning; a newer schema plays nothing) and is the SDK: `addAudio`, `removeAudio`, `audioOf`, and the CLI's
  `bun scripts/project.ts audio`. A line it cannot use is kept and written back, an index of a newer schema is never
  rewritten, and `addAudio` refuses a note that would make the design too large to open (Open's bounds less 16 MiB and
  100 parts of headroom) or one past 5,000 notes.
- **Which step a note belongs to.** The log revision the design was at when recording started: a replay plays it once it
  shows that revision, before the step after it. A comment made after a step therefore follows that step, and narration
  spoken before a step comes before it. With only the final path shown, position k plays the notes from the revision it
  shows up to the one the next position shows, so a note recorded during a left-out entry plays with the step before it.
  During a replay of the open design a note belongs to the revision shown; over a watched recording, which is another
  design, none is recorded.
- **Notes after the fact** (owner's request, 2026-11-18). A design can be narrated after it was built, as a tutorial:
  File › Replay Construction, move the replay bar's slider (or step) to a step, and press **Add note** beside the step's
  caption (or the bound key or mouse button). A play pauses so the note stays with that step; the note plays after the
  step and the next step waits for it. The bar shows how many notes the step has and plays them. Save works during the
  replay too.
- **Pacing.** A step lasts at least as long as its notes, in every pace: the next step waits for them to end
  (`holdForAudio`, `src/ui/pacing.ts`), rather than the replay cutting a note off. In recorded time the added wait
  moves every later step by as much. The replay bar's Audio box turns notes off, and the steps take their pace alone.
  A step forwards plays the notes where it lands; a pause or a seek silences them.
- **Recording** (`src/ui/voice.ts`). A keyboard key (by `KeyboardEvent.code`, default V, which no command uses) and a
  mouse button (middle, back or forward; default forward), each *hold to speak* or *press to start, again to stop*,
  kept in localStorage; plus the app bar's microphone. MediaRecorder records Opus in WebM (Ogg, MP4 on Safari); the
  duration is measured while recording, because a browser's WebM recording often names none. A press shorter than
  0.3 s is dropped; a note stops at 15 minutes; the microphone stays open a minute after a note so the next one keeps
  its first word. Typing into a field and Ctrl/Cmd/Alt chords never record; a bound side button is kept from going back
  a page; the mouse binding reads mouse events, so it works while another button is held. A note being recorded counts
  as an unsaved change: New Design and Open end it, add it to the design it was recorded on and ask before dropping
  that design, and leaving the page asks; a note never lands in the design that replaced its own. No note starts while
  Export Video records (it would pause the replay the export is recording).
- **Playback** (`src/ui/narration.ts`) decodes each clip once through Web Audio when the replay begins. A replay of
  the open design plays its notes, those recorded this sitting included; Watch Recording plays the watched file's own.
  Export Video adds the notes as an audio track (`video/webm;codecs=vp9,opus`).

Not built: trimming or moving a note to another step, a waveform in the timeline, captions from speech, notes recorded
by an agent (text to speech through `addAudio` is the seam).

Later, at the owner's request (2026-11-18): **several people editing the same model at the same time, talking while they
do.** Each person's edits would land in the one log as they do now, with `expected_revision` refusing a stale write, and
each person's view, pointer and dialogs would stream as a live session track, as the recorded track is for one person.
The voice notes would become a live audio discussion; recorded beside the log, keyed by revision as notes are, it would
play back with the replay like any other note. Not designed yet: who may edit what at once, how two people's refused or
conflicting edits are shown, and how the audio travels between them (WebRTC is the likely carrier).

Later, at the owner's request (2026-11-18): **speech that builds the model.** Instead of only recording what is said,
forward it to an AI agent (speech to text, then the agent's calls through `DesignOps` as any agent's are), so a person
describes a step and the agent makes it. The spoken request and the agent's steps would land together: the audio as a
note at the revision it was spoken, the steps in the log with the request as their `intent`, so a replay shows and
plays how the design was talked into being. Not designed yet: confirming a step before it lands, and correcting the
agent by voice (undo by speech).

## Effort

Step 1: human L / CC M. Step 2: human M / CC S. Step 3: human L / CC M. Step 4: human L / CC M, its polish
items S each.
