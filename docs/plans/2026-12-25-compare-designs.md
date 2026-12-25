# Compare two designs: which bodies were added, removed or changed

**Status:** built 2026-12-25 (command, `nuocad-mcp`, dialog). The owner asked on 2026-12-25 for upstream's comparison of
two saved designs (solidcraft #35710, merge `5961549b18a79fff4998c2c76256fa1725186794`, issue #35709). The decisions
below were made while building it; none was put to the owner before, so each may still be changed.

It extends `inspect.compare` (two bodies of one design, ported 2026-12-22) to two whole designs, and builds on two
decided sections of [`../design.md`](../design.md): the log is the document, and entities are named by the step that made
them. The asset name `assets/<sha256>.nuocad` is the one the extensions plan
([2026-11-18](2026-11-18-extensions-mesh-assemblies.md), "Linked designs (A3b)") fixed for a design file kept as an asset.

## What upstream has

`crates/engine/src/version_compare.rs` is a function of the engine, with no command, dialog or CLI verb at the pin
`0b976da3`; an open upstream pull request (#37339) adds `solidcraft-cli compare`. It takes the bytes of two design files, a
tolerance (default 0.1 % of the size of both, 0.001 to 1 mm) and a time limit. It answers one row per body (`body`,
`change`: added, removed, changed or unchanged, `volume_a`, `volume_b`), the pieces of each surface that changed, `tolerance`,
`limited` and `warnings`. Bodies are paired by name, then by a similarity of volume, area, size and centre of at least 0.5.
Features are not compared.

## The command

`inspect.compare_designs`, a read of NuoCAD's own (`own: true`: upstream has no id for it). Upstream's names are kept for
what it also answers.

- **A side** (`a`, `b`) is `{file?, revision?}`: a design file, an earlier revision of it, an earlier revision of the open
  design (no `file`), or the open design as it is now (`{}`, the default for `b`). A `.nuocad` file is the whole history, so
  one file holds every state it went through.
- **Pairing** goes by the history first, since a step id is never reused: two bodies made by the same recorded step are one
  body, whatever its name or shape. A pattern makes all its copies in one step, so each copy is known by that step and its
  place in the pattern. What is left is paired as upstream does, by equal name, then by similarity. A component's body is
  paired place by place.
- **Joined and split bodies.** A body the other design's history used up in a later step is `removed`, with that step
  (`removed_by`) and the bodies the step made or changed (`into`), followed on where a later step used those up too; it
  is not paired by name or shape with something else, and neither is one whose step is there but does not build. A body
  made from another one (a copy, a piece) is `added` with `from`.
  A piece of `solid.split_body` is a body of its own step: `added` with `from` the body it was split off; the other way
  round, where the split is not there, `removed` with `into` the body it is part of. Its `steps` name what built that body
  up to the split, and not what was done to it, or to another piece, afterwards.
- **Unchanged** means no sampled place of either surface is further than `tolerance` from the other (default 0.01 mm, that
  of `inspect.compare`). Upstream's 0.1 % would call a 0.4 mm shift on a 400 mm plate unchanged. A pair that shares its
  recorded steps is the same kernel body and is not measured. A pair that cannot be compared is `not_compared`, never
  `unchanged`.
- **Steps.** When the designs share history, `steps` lists the steps only one of them has and those whose parameters
  differ (with both values), and each changed body names the ones it is built from, and a moved one those that place its
  component. For two unrelated files it is null.
- **`evidence: true`** adds upstream's coloured pieces, for a view: added and removed bodies whole, and of a changed body
  the part of its surface that differs, on each side.
- **Time limit** 300 s as upstream's CLI: past it there is an error, never a partial answer. It is checked between bodies, not while the designs are rebuilt (`TODOS.md`).

## Giving a file

The core reads no files. A design file's bytes go in as an asset `assets/<sha256>.nuocad` for the read and are let go after
it; it is never saved into the open design and does not count towards what a project may hold.

| Where | How |
|---|---|
| `nuocad-mcp` | `file` is a path below its folder, as every file it reads (`nodeDesignReader`) |
| Browser, desktop app | the dialog's file picker |
| An agent in the open tab or desktop app | states of the open design by `revision`; no path, as for the other file commands there |

## The dialog

SOLID › INSPECT › Compare Designs: two sides, each the design now, as last saved, after an entry of the history, or a file;
the rows with their volumes; the steps that differ. The bodies that differ are drawn over the design, green where only the
second side has the surface and red where only the first has it.

## Left out

In `TODOS.md`, "Compare Designs: what is left".
