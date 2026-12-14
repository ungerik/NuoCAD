# Demos

One demo per feature group: a short, clean construction of a part a person recognises, scripted so it can be watched
step by step and then taken over as an editable design. The plan is "Feature demos" in
`docs/plans/2026-11-18-construction-replay.md` (steps D1 to D5). In the app, Help › Demos… lists them by group (an
empty design links there too) and plays the one picked at the demo pace; File › Watch Recording… on its `.nuocad`
plays it too. Every demo here is in the gallery: the app bundles this folder (`src/ui/demoCatalog.ts`).

Every demo is also a test. `tests/sessions.test.ts` gives each one the recorded sessions' checks (golden, file round
trip, backwards, cold, path, undo/redo, the app's Open, re-record from its calls and the same generated track) and the
demos' own: a title, a group and an order, a caption on every step, no refused call, no failed step and no open conflict
at any entry, a track made for its log, and a line in the table below.

## A demo against a session

A recorded session in `tests/sessions/` tests behaviour: refusals, undo dead ends, edge cases. A demo shows how a
feature group is used, to a person seeing it for the first time:

- **One part, built the way a person would.** Each step moves the part forward; no step exists only to test a rule.
- **Only what works.** No `refused` call; the recorder rejects one in a demo.
- **A caption per step** (`say`): one or two plain sentences on what the step does and why, shown while it plays. The
  `intent` stays the short line the replay bar and the timeline show.

## How

Write `demos/<name>.calls.json`: the calls file of `tests/sessions/README.md` ("From a script") with a header that
makes it a demo:

```json
{
  "title": "Sketch basics",
  "group": "Sketch drawing",
  "order": 1,
  "description": "What the demo builds and which commands it shows.",
  "calls": [
    { "intent": "a sketch on the XY plane", "say": "Every part starts with a sketch on a plane.", "call": { "op": "sketch.create", "params": { "plane": "XY" } } }
  ]
}
```

Then record it, which writes `<name>.nuocad`, `<name>.golden.json` and `<name>.png` beside it: the last is the
gallery's picture of the finished part, drawn from the home view (`src/runtime/thumbnail.ts`). The project also gets a session track
generated from the calls (`sessions/demo.jsonl`, `src/runtime/demo-track.ts`): each step's caption, the tool, the dialog
card (Create Sketch, Extrude, Fillet, Combine) and a click at every point a sketch command places, so the replay shows
the pointer as it does for a recording made by hand. Recording again keeps voice notes added with
`bun scripts/project.ts audio` while the log comes out the same, and refuses (`E_AUDIO`) when it changed.

```sh
bun scripts/project.ts record demos/<name>.calls.json
```

Watch it in the app (`bun run dev`, Help › Demos…) before committing: a demo is read by people. When a change
moves what a demo builds, the test names the first entry that moved; fix the code, or record the demo again when the
move is meant and say why in the commit.

## The demos

| Demo | Group | Shows |
|---|---|---|
| `sketch-basics` | Sketch drawing | a sketch on XY, Line, Tangent Arc, the three circle tools, Center to Center Slot, Inscribed Polygon, Finish Sketch, Extrude: a mounting plate with holes |
