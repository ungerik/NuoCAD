---
name: design-part
description: Model or change a part in NuoCAD through its MCP tools - sketches with constraints and dimensions, extrudes, fillets, holes - then look at it and measure it. Use when the user asks to design, model, draw or change a part, plate, bracket, housing or other solid in NuoCAD, or to open or save a .nuocad file.
---

# Design a part in NuoCAD

NuoCAD keeps a design as its history: every change is a step (a sketch, an extrude, a fillet), and the shape is what
replaying the steps builds. A step can be changed later and everything after it is built again. Bodies, sketches and
faces are named by the step that made them, so a rename or an earlier change does not break what refers to them.

The `nuocad` MCP server holds one design at a time. It starts with an empty one, or works in the design open in the
user's own NuoCAD when they let agents in there. Its instructions explain the tools; this skill is how to use them well.

## Before the first change

- Read `get_state`. At revision 0 with no steps the design is empty. Otherwise it is the user's: add to it, take the
  revision from there, and count the steps from there too. A reply says so when the server moves to the user's open
  NuoCAD, which it does only before you change the design or open, save or export a file.
- Find commands with `list_commands` and a filter (`sketch.*`, `solid.*`, `inspect.*`), and call `describe_command`
  for a command before its first use: it gives each param's type, unit and default, and which params go together. NuoCAD
  0.7.1 and older list some commands' params by name only: the worked example below shows the common ones. A refusal
  names the param that was wrong and how to fix it.
- Lengths are in mm, angles in degrees, coordinates `[x, y]` in the sketch plane and `[x, y, z]` in the world. A
  sketch on `XY` lies at z = 0 and an extrude grows along +z.
- Every change carries an `intent` (why, in one line: it stays in the history the user reads) and the
  `expected_revision` it was decided on: take it from the last reply. A stale revision is refused; read `get_state`
  and decide again.

## How to build

1. **Plan the steps as a person would name them**: "the plate's outline", "5 mm plate", "round the corners",
   "four M3 clearance holes". One step per idea makes the history readable and each idea changeable on its own.
2. **Sketch, then make it a solid.** `sketch.create` on a plane, draw (`sketch.rectangle.two_point`, `sketch.line`,
   `sketch.circle.center`, …), `sketch.finish`, then `solid.extrude` with a `name`: that name is the body's name.
   - `sketch.finish` answers a `not_fully_constrained` notice while the sketch can still move. Add constraints and
     dimensions (`sketch.dimension`, `sketch.constraint.*`) where the user gave a size or a relation, so a later change
     keeps the intent. `sketch.line` with `infer: true` takes horizontal and vertical lines as constraints.
3. **Name edges and faces by role.** The extrude's reply lists its faces and edges by role: `side:l1` is the side
   made from sketch line `l1`, `side:l1|side:l2` the edge where two sides meet, `top`, `bottom`. A command takes them
   as `{step, role}`, `step` being the extrude's step id (`feature` in its reply, or `get_state`). In a `batch`, `"$3"`
   is the id of the batch's step 3.
4. **Use `batch` for steps that belong together.** They land together or not at all, and one undo takes them back.
   Each step of a batch is a step of the history, so the revision moves by one per step: take the next
   `expected_revision` from the batch's reply.
5. **Look after every feature.** `screenshot` draws the design from your own camera: `view` (`top`, `front`, `iso`, …)
   turns it, `labels` tags bodies, faces or edges and answers a table of the references they stand for. Check that
   the picture shows what you meant before you say it is done. To look inside or behind a part, fade or leave out bodies
   for that one picture: `"opacity": [{"percent": 25, "bodies": ["Shell"]}]`, `"hide": ["Lid"]` or `"isolate": ["Pin"]`.
6. **Measure what matters** with `read` and `inspect.measure` (volume, area, bounding box) rather than estimating.
7. **Save** with the `file` tool: `file.save` with a `path` ending in `.nuocad`, relative to the server's working
   folder. `doc.open` opens one from there. A save refused with `Conflict` would have replaced another
   design or someone's changes: ask the user before you pass `overwrite: true`. In the user's open NuoCAD neither is
   available: the user saves there.

## Asking the user

When the next step hangs on something only the user can point at or judge (which face, how thick) and the server has a
`user` tool (after NuoCAD 0.12.0; it needs their open NuoCAD), ask there with `user` instead of guessing or describing faces in words:

- A pick: `{"id": "user.ask", "params": {"prompt": "Which edges should be rounded?", "pick": {"kinds": ["edge"]}}}`
- A value: `{"id": "user.ask", "params": {"prompt": "How thick should the plate be?", "values": [{"step": "<the extrude's step id>", "param": "distance", "min": 3, "max": 12, "by": 0.5}]}}`

The answer has the refs to give the next command. A value they set is in the design already: take the revision from the
answer and don't amend it again. `state: "waiting"` means the card is still open: call `user.answer` to wait on.
`Unavailable` means the session is not in an open NuoCAD (none is linked, or the session stayed on its own design):
ask in the chat.

## Changing a design

- Change a step with `amend` (its `step_id` from `get_state`, and the params that change); later steps rebuild. After
  bodies were renamed, or an edit renamed the edges of a fillet or chamfer, send `current_names: true` with it to name them
  as they are called now.
- Take a step out with `retract`. `edit.undo` and `edit.redo` work as in the app.
- Read what a change did: its reply lists the bodies that changed (volume before and after) and, under
  `changed.steps`, every later step whose status moved, with a `steps_broke` notice when one no longer builds. Such a
  step stays in the history and says why; fix it with another amend rather than starting over.
- Place features so they follow the design: on a sketch on a face (`plane: {"face": {"step": …, "role": "top"}}`)
  rather than at fixed world coordinates, which stay where they were when the face moves. With `"project_edges": true`
  that sketch starts with the face's outline as linked curves (`created` lists them) to dimension and constrain to.

## Worked example: a mounting plate

A 60 × 40 × 5 mm plate, its vertical corners rounded to 3 mm, with four M3 clearance holes 5 mm in from the corners.
The holes sit on points of a sketch on the plate's top face, so they follow the plate when it changes.

```json
{"tool": "batch", "arguments": {"intent": "a 60 x 40 x 5 mm mounting plate with rounded corners and four M3 clearance holes", "expected_revision": 0, "steps": [
  {"id": "sketch.create", "params": {"plane": "XY", "name": "Outline"}, "intent": "the plate's outline"},
  {"id": "sketch.rectangle.two_point", "params": {"p0": [0, 0], "p1": [60, 40]}, "intent": "60 x 40"},
  {"id": "sketch.finish", "params": {}},
  {"id": "solid.extrude", "params": {"distance": 5, "name": "Plate"}, "intent": "5 mm plate"},
  {"id": "solid.fillet", "params": {"radius": 3, "edges": [
    {"step": "$3", "role": "side:l1|side:l2"}, {"step": "$3", "role": "side:l2|side:l3"},
    {"step": "$3", "role": "side:l3|side:l4"}, {"step": "$3", "role": "side:l1|side:l4"}]}, "intent": "round the vertical corners"},
  {"id": "sketch.create", "params": {"plane": {"face": {"step": "$3", "role": "top"}}, "name": "Holes"}, "intent": "where the holes go, on the top face"},
  {"id": "sketch.point", "params": {"point": [5, 5]}},
  {"id": "sketch.point", "params": {"point": [55, 5]}},
  {"id": "sketch.point", "params": {"point": [55, 35]}},
  {"id": "sketch.point", "params": {"point": [5, 35]}},
  {"id": "sketch.finish", "params": {}},
  {"id": "solid.hole", "params": {"sketch": "$5", "clearance": "M3"}, "intent": "four M3 clearance holes"}]}}
```

`solid.hole` drills at every point of the sketch it names; `clearance: "M3"` takes the ISO 273 clearance diameter
for an M3 screw, through the plate. The batch made 12 steps, so the design is at revision 12. Look at it from above,
with its edges tagged, and measure it:

```json
{"tool": "screenshot", "arguments": {"view": "top", "labels": "edges"}}
```

```json
{"tool": "read", "arguments": {"id": "inspect.measure", "params": {"body": "Plate"}}}
```

The plate should be one body of about 11,800 mm³. Save it:

```json
{"tool": "file", "arguments": {"id": "file.save", "params": {"path": "plate.nuocad"}}}
```

To make the plate 8 mm thick later, amend the extrude (step 3 in `get_state`, counting from 0) rather than building
it again:

```json
{"tool": "amend", "arguments": {"step_id": "<stepId of step 3 in get_state>", "params": {"distance": 8}, "intent": "thicker plate", "expected_revision": 12}}
```

The fillet, the hole sketch on the top face and the holes rebuild on the thicker plate. Had the holes been placed by a
3D `position` at z = 5, they would no longer be on a face: the reply would list them under `changed.steps` as
failed, with a `steps_broke` notice.
