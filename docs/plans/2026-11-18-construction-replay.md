# Plan: construction replay (play a design's recorded steps back)

Written 2026-11-18 from an investigation of the code at `7f8922a` and of solidcraft at
`122f11357011` (the pin). Status: steps 1 to 4 built 2026-11-18, step 4's follow-ups included (see "Built"), and voice notes on top (see "Voice notes"). It is NuoCAD's own feature, not a port
unit: only step 1 touches ledger rows (`file.save`, `file.new`). It sits beside milestone 4
("Files and views") of the porting guide's roadmap (§16), because saving and opening a project is
its first step, and it serves milestone 5 ("Human testing") by turning every hand session into a
test.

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

- **No way out or in.** `PilotCadOps.entries()` (`src/ops/cadops.ts`) is used by tests only; the runtime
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
- **Where the playback controls go.** The timeline's four disabled buttons (`src/ui/shell/Timeline.tsx`)
  are upstream's history-marker buttons and belong to `timeline.roll_to`, which changes where new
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
```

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
`Replayer`. It never touches the open document: this is what `PilotCadOps.preview()` already does with a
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
   - The clock and the id minter passed into `PilotCadOps` (defaults as today), so a test builds the same
     log twice.
   - Runtime protocol: a request that returns the log and one that replaces the document with a loaded
     one (a fresh `PilotCadOps` on the same kernel and solver).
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
- **Autosave and crash recovery:** entries written to browser storage (OPFS or IndexedDB) as they land. The
  zip cannot be appended to cheaply, so it stays the save and export form.
- **Rolling the history marker** (`timeline.roll_to`, `timeline.rollback`): a port unit of milestone 3; it
  changes the document, a replay does not.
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
  naming the dialog a step was made with and its field values.
- Step 4's follow-ups: an extrude or fillet grows to its size before it lands (the runtime's `replay.grow`, a preview
  at a fraction of its distance or radius over the design before it); with no camera recorded the view turns onto a
  sketch that opens and onto the bodies a step makes or changes; Export Video plays the replay from the start and
  records the viewport, the pointer and the captions as WebM, or MP4 where the browser records no WebM (`src/ui/video.ts`,
  MediaRecorder, at most 1920 px wide and 30 minutes long).
- After review: Open and Watch Recording read the file in a worker (`src/project/read-worker.ts`), and on the page
  where no worker starts; Save says when the file carries the sitting's session track, and File › Save a Copy Without
  Sessions… writes a copy with the same log and no `sessions/` files, for sharing; the messages of the file commands
  and of a replay that would not begin stay out of the track (they can name other files); Export Video says the video
  stays on this machine until it is shared (the last risk above); a project entry named `__proto__` is refused.

## What else the recording is good for

Kept here so the ideas are not lost; none is planned.

- **Testing:** a "copy session" button that makes a bug report one file, and a shrinker that cuts a failing
  log to the smallest one that still fails; the same recording through two kernels or two solvers; per-step
  timings from real sessions as a benchmark; recorded parameters perturbed as a fuzzer that expects typed
  errors; a migrated log checked against its fingerprint.
- **Product:** a tutorial that plays a step, waits for the learner to do the next, and checks their entry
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
forward it to an AI agent (speech to text, then the agent's calls through `PilotCadOps` as any agent's are), so a person
describes a step and the agent makes it. The spoken request and the agent's steps would land together: the audio as a
note at the revision it was spoken, the steps in the log with the request as their `intent`, so a replay shows and
plays how the design was talked into being. Not designed yet: confirming a step before it lands, and correcting the
agent by voice (undo by speech).

## Effort

Step 1: human L / CC M. Step 2: human M / CC S. Step 3: human L / CC M. Step 4: human L / CC M, its polish
items S each.
