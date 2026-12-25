# Every body a step makes, where a command takes bodies

**Status:** built 2026-12-25. Upstream reference: the ledger pin `0b976da3`, #23780 (`0d8efc643ab`) and #35016
(`a04dce878a2`). What is left is under "Left out".

A command that takes bodies takes them by name, and each name is bound to the step that made the body. That binding
survives a rename, but it is a fixed list: an import whose new file has one more part, or an extension step whose count
goes up, makes a body no later combine or move knows of. Upstream lets a command name a feature, whose bodies it takes
whichever they are. This plan ports that.

## What it is

| Param | On | Beside |
|---|---|---|
| `target_features` | `solid.extrude`, `solid.revolve`, `solid.sweep`, `solid.loft`, `solid.pipe`, `solid.coil`, `solid.emboss`, `surface.thicken` | `targets` |
| `tool_features` | `solid.combine` | `tools` |
| `body_features` | `solid.move`, `solid.remove`, `surface.stitch` | `bodies` |

Each is a list of step ids. A step's bodies are the ones it made or changed that stand where the step taking them runs.
`src/ops/featureBodies.ts` has the rules, `Replayer.withFeatureBodies` works the bodies out on each rebuild, and the step
then runs as if it had listed them by name.

## Decisions

Upstream's behaviour throughout, except where NuoCAD's references work another way.

1. **A step is named by its step id**, never by its number or its name (upstream takes both). A rename changes nothing.
2. **The bodies are never recorded.** They are worked out at each rebuild, so an edit, an undo and a redo need nothing of
   their own.
3. **A step that failed, was deleted or has no bodies left** is left out with a warning on the step that lists it, and so
   is a body listed by name that is gone. With nothing left the step fails and says why. It never takes every body
   instead, which is what leaving out `targets` means.
4. **A body a later step used up** (a combine's tool) is no longer among the step's bodies; the step that used it up has
   what became of it. **One a later step changed** is taken as it is there. A cut that parts a body leaves one body in
   pieces in NuoCAD, so it is still that one body.
5. **An import's step, and an extension's, stands for the bodies of all the steps it generated.**
   **A split's step stands for all its pieces:** the body it cut and each further one, which is a step of its own
   (`solid.split_piece`). A step before the split has the piece that kept its body, as upstream.
6. **Generated steps an edit adds are placed before the first step that takes their owner's bodies.** The log only grows
   at its end, so a third part of a revised file would otherwise come after the move that is to take it. Folding the log
   does this (`src/log/stepOrder.ts`), so replay, the checks, undo, Paste New and the timeline agree on one order. The log
   file is not changed, and a design without these params keeps its order. Steps placed so stay there when the step that
   took them is deleted or takes them no longer: the steps after it may build on their bodies.
7. **Paste New** copies a list of steps like any reference: a step copied along becomes its copy. An outside step that
   takes bodies by step is frozen into the copy's snapshot, not brought in as a step of the copy.
   A copied step that lists an outside one lists the snapshots of its bodies instead. The outside step stays for bodies
   the copy only reads or misses, as a body named there does, and is left out where it has none, so that the copy never
   changes what it makes later.
   The snapshots come beside the copied step, so a copied join or stitch records the order its bodies had
   (`decided.feature_order`): it keeps the first it meets.
8. **Another component's step** may be listed where another component's body may be named. A move records where each
   component stood when it landed (`decided.feature_frames`), as it does for bodies listed by name, and where the ones
   above it did. A component that gets a body only later (a part a new file adds) is recorded when its owner is rebuilt, as
   it would have stood then: every part of an assembly moves alike, however the assembly is turned.
   A step or a body that an edit adds to a move is taken as it stands at the edit, and so is what that step makes later.
   Which bodies a listed step has is sometimes known only once it has run (a cut that names none). A sketch edited after
   such a move waits for it, unless they would then wait for each other: it is built without, and the design once more
   with the wait where the move did take a body the sketch reads (`Replayer.replayPass`).
9. **A move that lists steps names every face with its body's maker**, also while there is one body, so a face keeps its
   name when their number changes.
10. **The reply says what was taken:** `taken` lists each step with the names of its bodies, and `warnings` what was left
    out. The evaluation of each step (`StepResult.taken`) has it too.

## In the app

While a body field is active (Combine's Tool Bodies, Move/Copy's Bodies, Target Bodies of Extrude, Pipe, Sweep and Coil), a
click on a step in the timeline or on its browser row puts the whole step in the field, shown as "all of Import1"; a second
click takes it out. A step that has no bodies, or that comes after the step being edited, is refused with the reason.
Steps selected before Combine or Move/Copy starts go in too. `src/ui/dialogs/stepPicks.ts`, `bodyPicks.ts` `pickStep`.

## Left out

- `body_features` with `solid.move`'s `copy`: each copy is a step of its own here, so their number can't follow.
- `body_features` on `surface.thicken`: a thicken grows one surface here.
- Loft, Revolve, Thicken, Stitch and Remove have no body field in the app yet; an agent or a script gives them steps.
- The Emboss dialog has no Target Bodies; an edit keeps the steps the emboss lists.
- `tool_body_features` of Split Body, the bodies it cuts with.
- Upstream's commands NuoCAD does not have (Scale, Stock, Boundary Fill, Living Hinge, Cell Grid) take these
  params with the command when it is ported: a line in `FEATURE_SELECTIONS` and the overlay's schema.
