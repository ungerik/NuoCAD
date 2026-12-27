# BenchCAD's parts as test cases

A case is one of BenchCAD 1.0's edit records: a part, an instruction, and the edited part, both parts as STEP files.
NuoCAD builds the part with its own commands, makes the edit as a user would, and a test holds both results to
BenchCAD's files exactly. The plan is `docs/plans/2026-12-21-benchcad-corpus.md`; the licence of the files is in
`NOTICE.md`.

## Adding a case

1. **Choose** a record in `selection.md`, and read its code and its edit:
   `uv run scripts/benchcad-lift.py show <record_id>`. (The first call downloads 114 MB into `~/.cache/nuocad`.)
2. **Lift** its files: `uv run scripts/benchcad-lift.py lift <record_id>` writes `tests/fixtures/benchcad/<record_id>/`.
3. **Write the calls file** `tests/sessions/benchcad-<record_id>.calls.json`, as `tests/sessions/README.md` describes:
   first the original, then the edit as the smallest change that makes it (an amend, a parameter, a retract, a new
   step; never a rebuild). Put the index of the edit's first call in `case.json` as `edit_from`.
   The core holds at most 40 cases of at most 2 s each. A slower case, or one the core has no room for, goes in
   `tests/bench/sessions/` instead.
4. **Record it**, on Node: `node scripts/project-node.mjs record tests/sessions/benchcad-<record_id>.calls.json`.
5. **Check it:** `scripts/test.sh --bench <record_id>` prints the seconds the case takes and runs every check except
   opening each sketch again and finishing it unchanged. The regular suite runs that check on the core cases only.
   A removal names the faces it took away: when the failure lists exactly those, copy them into `case.json` as
   `lost_faces`.
6. **Update the selection:** `uv run scripts/benchcad-lift.py selection`. It reads the port ledger too, so the records
   a newly ported command unlocks turn from "waiting for" into "candidate". Put what you learned about a record in its
   Note; a record you looked at and did not take gets a note that starts with `Dropped:`.

Then `scripts/test.sh --unit` as for any change.

## What helps when writing the calls

- CadQuery centres `box` and `cylinder` on the origin. Start the sketch on an explicit frame at the lower face:
  `"plane": {"origin": [0, 0, -8.6], "x_dir": [1, 0, 0], "y_dir": [0, 1, 0]}`.
- When the edit moves an offset workplane, put the sketch on a `construct.plane.offset` step, as `t2med_table` does: the
  edit is one amend of the plane's distance, and the sketch follows.
- On NuoCAD's XZ plane y is −Z, so CadQuery's `(x, z)` there is `[x, -z]`.
- `polygon(6, d)` is `sketch.polygon.inscribed` with `diameter: d` and `angle: 0`.
- `extrude(d, taper=t)` is a `distance` of d · cos t and a `taper` of −t.
- For an edit that sets one value from another, make the other a parameter in the original, and amend to an expression.

## `case.json`

The first seven fields are BenchCAD's. NuoCAD's own, all optional:

| Field | Meaning |
|---|---|
| `edit_from` | The index in the calls file of the edit's first call. Without it only the original is checked. |
| `lost_faces` | The faces the edit takes away, as `$<n>:<role>` (`$<n>`: the call that made the step). Every other named face must keep its name. |
| `asks` | The intents of the steps that ask during the edit because it orphaned what they refer to. The edit answers them with `resolve`. |
| `left_asking` | Those that still ask at the end. |
| `pieces` | How many separate solids the edited part is, for a copy that stands beside the part without touching it; 1 when absent. The calls join them into one body. |
| `loosened` | `{ "why": …, "relative", "mm", "iou": "points" or a number }`: a looser tolerance than the other cases get, and always why. `"iou": "points"` compares by sample points where OCCT's booleans fail on the pair. A number instead of `"points"` is the least IoU those points must give, for a thin part whose two meshes differ. `"counts": { "orig": [faces, edges], "gt": [faces, edges] }` are NuoCAD's own where they differ from the reference's: it splits a wall the reference holds in one, or the reference holds slivers NuoCAD's part does not. |
