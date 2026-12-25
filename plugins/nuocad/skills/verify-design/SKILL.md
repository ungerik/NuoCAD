---
name: verify-design
description: Check a NuoCAD design against what it must meet - gaps and clearances between bodies, overlaps, intended contact - and record those as requirements that NuoCAD checks again after every change. Use when the user asks whether parts fit, collide or keep a gap, wants a clearance or tolerance kept, or wants a design checked before an export or a hand-off.
---

# Verify a NuoCAD design

A check answered once goes stale with the next change. NuoCAD keeps **requirements** in the design's history instead:
each one is checked again whenever the design is built, including after an earlier step was amended, and an export
warns while one is not met. Measure to answer a question now; record a requirement for anything that must stay true.

## Measure

All through `read`; each answer names the revision it measured.

- `inspect.clearance`: which bodies overlap and by how much, which come closer than `clearance` mm and where (the
  closest points and the faces there), and each body's nearest neighbours. `pairs: [["A", "B"]]` limits it to pairs.
- `inspect.interference`: the volume two bodies share.
- `inspect.gap`: the gap between two bodies, or chosen faces of them, optionally `along` a direction.
- `inspect.distance_to_body`: how far 1 to 256 points lie from a solid's skin, negative inside its material, with the
  closest point and the face there: a wall's thickness at a spot, or whether a screw's path stays clear.
- `inspect.measure`: volume, area and bounding box of a body.
- `inspect.compare`: how body `b` differs from body `a` where the two stand: volume, area, the largest distance between
  their surfaces, and each place where only one has material. Use it to check a changed part against its original, or a
  part against a STEP file (`file.insert_step`). It aligns nothing: line the bodies up with `solid.move` first. A volume
  with `measured_by: "sampled"` is approximate.
- `inspect.parameter_variants`: up to 12 named sets of parameter values side by side, each rebuilt in a copy: the volume
  beside the design's own, and which steps would fail, which sketch planes turn over and which requirements would be
  missed. `inspect.parameter_sweep` says what breaks, without volumes, for one parameter over a range. A value that a
  parameter or a sketch cannot take comes back with an `error` instead of a list of failed steps. Use them before you
  change a parameter or say that a design works at every size.
- `inspect.compare_designs`: which bodies were added, removed or changed between two designs, and which steps differ.
  `a: {revision: 12}` compares the design as it was then with how it is now, so it shows what your own edits did: note the
  revision before you start (`get_state`). With `nuocad-mcp`, `{file: "old.nuocad"}` names a design file below its folder.
  A body is known by the step that made it, so a renamed one is not reported as removed and added.
- A `screenshot` with `labels: "bodies"` shows which bodies are where and which are hidden from that side.
  `isolate`, `hide` and `opacity` show some bodies alone, leave some out or fade them for that one picture, so you can
  check what lies inside or behind; the design and what the user sees stay as they are.

## Record what must stay true

All through `execute`. `prose` (why, in a sentence a person reads) is mandatory; give `source` too when the number
comes from somewhere (a datasheet, a drawing, "stated by the user").

- `requirement.clearance`: bodies `a` and `b` (or chosen faces of them) stay at least `min_mm` apart, optionally at
  most `max_mm`, optionally `along` a direction, after `allowances` that may close the gap (a tolerance, a coating).
- `requirement.no_overlap`: `a` and `b` share no volume (touching is allowed).
- `requirement.rationale`: a requirement in words only, such as a design decision; it is listed as inert, never as
  passing.
- `assembly.intended_contact.add`: two bodies are meant to touch or overlap (a press fit, a screw in its hole), so
  the checks do not report them.

`requirement.list` answers every requirement and how it stands now: `pass`, `fail`, `conflict`, `unknown` or `inert`,
with the gap measured and the margin. Read it before you say a design meets its requirements, and say which revision
it covered.

## When a requirement fails

- Change the design, not the requirement: amend the step that causes it and read `requirement.list` again.
- Loosening a requirement (amending its limit) or retracting one that is not met is refused unless it carries
  `weaken: {"reason": "…"}`. The reason stays in the requirement's history; ask the user before you weaken one.
- `file.save_mesh` (STL or 3MF), `file.export_step` and `sketch.export_dxf` are refused while any requirement fails or
  any step fails, conflicts or is skipped. `proceed: true` overrides unmet requirements only (never a failed, conflicting
  or skipped step) and names what is unmet in the reply; use it only when the user agrees.
- To write an export to disk, send it through the `file` tool with a `path` in the server's working folder, such as
  `part.step` or `part.3mf`. Through `read` the reply holds the file's contents instead, which is the only way while you
  work in the user's open NuoCAD.

## Worked example: two blocks that must keep a gap

Block B sits 1 mm beside block A, and must keep at least 0.5 mm from it.

```json
{"tool": "batch", "arguments": {"intent": "two blocks 1 mm apart", "expected_revision": 0, "steps": [
  {"id": "sketch.create", "params": {"plane": "XY"}, "intent": "A's sketch"},
  {"id": "sketch.rectangle.two_point", "params": {"p0": [0, 0], "p1": [40, 30]}, "intent": "A's outline"},
  {"id": "sketch.finish", "params": {}},
  {"id": "solid.extrude", "params": {"distance": 20, "name": "A"}, "intent": "block A"},
  {"id": "sketch.create", "params": {"plane": "XY"}, "intent": "B's sketch"},
  {"id": "sketch.rectangle.two_point", "params": {"p0": [41, 0], "p1": [60, 30]}, "intent": "B's outline, 1 mm past A"},
  {"id": "sketch.finish", "params": {}},
  {"id": "solid.extrude", "params": {"distance": 20, "name": "B"}, "intent": "block B"}]}}
```

```json
{"tool": "read", "arguments": {"id": "inspect.clearance", "params": {"pairs": [["A", "B"]], "clearance": 2}}}
```

```json
{"tool": "execute", "arguments": {"id": "requirement.clearance", "params": {"prose": "B must clear A by 0.5 mm so the two can be assembled", "source": "stated by the user", "a": "A", "b": "B", "min_mm": 0.5}, "intent": "keep B clear of A", "expected_revision": 8}}
```

```json
{"tool": "read", "arguments": {"id": "requirement.list", "params": {}}}
```

It passes with a 1 mm gap. Moving B's outline to 0.2 mm from A (B's rectangle is the sixth step in `get_state`) makes
it fail, and the next `requirement.list` says so:

```json
{"tool": "amend", "arguments": {"step_id": "<stepId of step 5 in get_state>", "params": {"p0": [40.2, 0]}, "intent": "B closer to A", "expected_revision": 9}}
```

```json
{"tool": "read", "arguments": {"id": "requirement.list", "params": {}}}
```

```json refused=Disabled
{"tool": "read", "arguments": {"id": "file.save_mesh", "params": {"format": "stl"}}}
```

The mesh export is refused while the requirement fails. Report the failure, the gap measured, and the change that
caused it; do not loosen the requirement to make the export pass.
