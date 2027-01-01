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
after it are carried over.

## Rules for all of them

- **One trial for every risky change.** `read edit.try` runs any change on a copy of the design at the present revision: it answers
  what the change itself would answer, and what it does to the rest (bodies with their sizes before and after, features that break or
  work again, conflicts, requirements, freedoms of sketches). Nothing of it stays. The same call sent to `execute` with that
  `expected_revision` lands what was tried; a design that moved since refuses it as a `Conflict`.
- A change refuses by default what would do silent damage (a feature that worked and would fail, an order that has to change, work
  that would be set aside) and names it; a parameter of the command allows it.
- What only looks is a read, also where upstream's command changes what its window shows.
- References are `{step, role}`, step ids, occurrence paths and the design's revision; none is the selection, the open tab or the camera.
- A measure at samples says that it is one, how dense, and what it did not reach. Only bounds that hold for every point of a region
  are called proven.
- One change is one undo step, and a saved design gives the same result when it is opened again.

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
| `timeline.delete` | built | Names features by step id or name. `dependents`: `refuse` (default; the refusal holds the whole impact), `delete` (they go too, each with why) or `keep_failing`. Answers what went, what survived though it used something deleted, and the impact. One undo. `tests/agent-history.test.ts`, `tests/mcp-agent-history.test.ts`, session `reworking-the-history`. Upstream deletes the selection |
| `timeline.roll_to` | built | A read: the design built up to `after` / `before` a feature, a `position`, or the `first_failure`, on a copy, with its bodies and failures there and any other read answered there. No marker stays; the head does not move. Same tests |
| `timeline.move_to_group` | built | A named group by id or name; where other features stand between, it refuses with what a reorder moves and does, until `order` says `reorder` or `keep`. `evaluation_order` says whether the design is built in another order now. `document.inspect` lists the groups. Left: the app's timeline does not draw groups (`TODOS.md`). Same tests, demo `changing-the-timeline` |
| `timeline.use_rebuilt` | built | `file.save` with `results: measures\|shapes` keeps what the bodies came out as (`results.json`); the read `timeline.compare_saved` (own) says per body `same`, `differs`, `missing_in_rebuilt` or `missing_in_saved`; `use: saved` brings a saved shape in as an import with its provenance, `use: rebuilt` goes back. Refused for results of another state of the design. Same tests |
| `file.revert_saved` | built | The saved file (or a `revision` of the log) as a head move: answers what is set aside, what is brought back, whether the histories share their beginning, the impact, and the call that goes forward again. A file whose history left the design's is landed after the last entry they share. Nothing is deleted. Same tests |
| `body.remove_history` | built | Makes an independent body beside the parametric one, exact, in the component asked for, with its provenance and the features and parameters it no longer reads; the original stays. Upstream drops the features. Same tests |
| `browser.find` | todo | |
| `browser.show_hidden_at` | todo | |
| `view.frame` | todo | |
| `view.normal_to` | todo | |
| `view.save` | todo | |
| `view.status_details` | todo | |
| `inspect.curvature_map` | todo | |
| `inspect.draft` | todo | |
| `inspect.accessibility` | todo | |
| `solid.loft.handles` | todo | |
| `document.certify_geometry` | todo | |
| `component.edit_in_place` | todo | |
| `component.paste_from_design` | todo | |
| `inspect.where_used` | todo | |
| `occurrence.drag` | todo | |
| `component.capture_position` | todo | |
| `component.unlock` | todo | |
| `sketch.auto_constrain_from_datum` | todo | |
| `sketch.constrainer` | todo | |
| `sketch.constraint.pierce` | todo | |
| `sketch.fit_curves_to_section` | todo | |
| `sketch.group.open` | todo | |
| `sketch.loose_ends.tie` | todo | |
| `sketch.replace` | todo | |
| `sketch.spline.handles` | todo | |
| `sketch.toggle_diameter` | todo | |
