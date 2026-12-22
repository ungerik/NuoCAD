# Plan: the workshop-plate slice (holes, chamfer, delete, parameters)

Written 2026-11-14 after the sync to solidcraft `22aa00d0072686af2faf1a1f310e9ee6a73ad2a8` (0.42.0). Status: proposed;
step 5 (parameters and expressions, cases 85 and 86) built 2026-12-20 as step P1 of
`docs/plans/2026-11-18-extensions-mesh-assemblies.md`, and `solid.hole` built 2026-12-18 there as step K4 (without
this slice's cases 84 and 88); step 3 (`solid.chamfer`, case 95) built 2026-12-22, with two distances, an angle and `flip` as
well; the delete and cases 84, 87, 88 and 94 not started. It cuts across milestones 2 ("Solids by hand") and 3 ("Edit by hand") of the porting guide's roadmap (§16),
because one part a person can make and then change by hand is a better test than either milestone alone.

## Why this slice

Upstream added seven analytic oracle cases built around a "workshop plate" (`tests/oracle/84`–`88`, `94`, `95`, with
`tests/oracle/W23a-workshop-acceptance.md` describing them). A 100 × 80 × 20 mm plate gets two Ø10 through-bores as separate
hole features, then four R10 vertical corner rounds and a 2 mm chamfer round the top. The cases check a change to one
parameter (`width` 80 → 100, `bore1_d` 10 → 12), deleting one bore while the other keeps its identity, and a four-bore
150 × 80 × 10 variant. This is the first workflow where a person makes a part and then edits it, which is the human-testing
milestone (guide §16, step 5) in small. The expected values are analytic (`"source": "analytic"`), so they can be copied as
data like the other oracle cases.

| Case | What it adds to what NuoCAD has | Needs |
|---|---|---|
| `84-plate-two-bores` | two through holes placed on the top face | `solid.hole` |
| `88-plate-four-bores` | four holes, another plate size | `solid.hole` |
| `94-plate-four-rounded-corners` | R10 fillets on the four vertical edges of a body that already has holes (`tangent_chain: false`) | `solid.hole`; references that survive the holes |
| `95-plate-rounded-top-chamfer` | a 2 mm chamfer on one top edge that runs round the rounded corners (`tangent_chain: true`) | `solid.chamfer` |
| `87-plate-bore1-deleted` | Bore1 deleted; Bore2 keeps its identity and position | `timeline.delete` |
| `85-plate-width-100` | `width` 80 → 100 as one edit; everything else follows | `parameters.*`, expressions |
| `86-plate-first-bore-12` | `bore1_d` 10 → 12 as one edit | `parameters.*`, expressions |

## Steps, in order

Each step lands with its test (porting guide §10) and its ledger rows in the same commit, and each ends with something a
person can try in the app.

1. **`solid.hole`, simple through holes (cases 84, 88).** The subset is `position: [x, y, z]` on a planar face, `diameter`
   as a number, `extent: through_all`, `direction` defaulting into the face. NuoCAD stores the face as a reference
   `(stepId, role)` plus the position in that face's frame, never as a world point (guide §8). The `Hole` feature kind
   gets the same subset. OCCT cuts a cylinder through the bounding box. Faces get roles (`hole:<step>:wall`) so later
   steps can reference them. Refused for now: threads, clearance holes, counterbores, countersinks, sketch-point
   placement, `single` (overlay `rejectedModes`). UI: a Hole tool that picks a face and a point on it, with a diameter
   value box and a live preview. Test: cases 84 and 88 with the parameters replaced by their numbers.
   *Decide first:* whether sketch-point placement (`sketch + points`) comes with it. The recipe uses face + position,
   but upstream's own dialog prefers sketch points; adding them later is additive.
2. **Fillet after holes (case 94).** NuoCAD's fillet already rounds edges picked by role (`{step, role}`) and the four
   vertical edges are extrude roles, so this step checks that roles survive a hole cut. If they don't, give the hole
   step a role map for the faces it leaves untouched. Test: case 94.
3. **`solid.chamfer`, equal distance (case 95).** The subset is `distance` on edges picked by role. OCCT's chamfer, like
   its fillet, follows tangent chains (checked 2026-11-14 through replicad: one pick beside a rounded corner gives the same
   10 faces and volume as picking the three chain edges, for both), so
   upstream's default `tangent_chain: true` is what NuoCAD does; `false` is refused. *Built 2026-12-22 with `distance2`, `angle` and `flip` too, which fitted the same unit.*
   `Chamfer` feature-kind subset. UI: a Chamfer tool next to Fillet. Test: case 95.
4. **`timeline.delete` (case 87).** Deleting a feature appends a retract entry (the log is append-only, guide §3). Its
   dependents fail or are skipped with the §7 outcomes visible, and undo brings it back. Bore2's references must not move
   when Bore1 goes: holes are separate steps referenced by role, so they shouldn't, and the test proves it. The `features`
   list form comes in the same step; folders (`groups`) are out of scope. UI: Delete in the timeline's context menu and
   the Delete key on a selected feature, with the dependents named before anything is removed.
5. **`parameters.add` / `parameters.change` and expressions (cases 85, 86).** This is the largest step, and it lands
   the `ExpressionEvaluator` seam (`spec/cad-api.ts`, `ExpressionEvaluator`). A numeric field that accepts an expression
   (extrude `distance`, a dimension's `value`, a hole's `diameter`, fillet and chamfer sizes) stores the expression text
   in its step. A parameter change is one log entry, and replay re-evaluates every field that reads it. Ledger rows that
   say "expressions are not ported" (`sketch.dimension`, `sketch.circle.center`, `sketch.point`, …) are revisited, one
   decision each. UI: a parameters table (name, expression, value, unit) and value boxes that take an expression.
   *Decide first:* whether parameter names may be typed directly into a dimension (`width = 80`, upstream #2916) in this
   step or later.
6. **The recipe translator (guide §10).** Rather than writing more oracle cases by hand, translate `recipe.json` into
   NuoCAD ops by upstream's rules (`apps/solidcraft-cli/src/recipe.rs`), starting with the ops this slice adds (`hole`,
   `chamfer`, parameters). This step opens the way to the remaining oracle cases, so it may move earlier if step 1's
   hand-written fixtures prove tedious.

## Done when

- The seven cases pass at their tolerances through `PilotCadOps`, as an agent would call them.
- A person can make the plate in the app, change `width` and `bore1_d`, delete Bore1, and see Bore2 stay put.
- The ledger rows for `solid.hole`, `solid.chamfer`, `timeline.delete`, `parameters.add`, `parameters.change`,
  `expr.evaluate`, `Hole` and `Chamfer` are `ported`, each with its decisions in `notes`, and the seven fixtures have rows
  and `ATTRIBUTION.md` entries.

## Risks

- **Expressions reach every numeric field.** Step 5 touches every ported command's schema. Mitigation: one shared
  `NumberOrExpr` schema and evaluator, with the ledger decisions batched in one commit.
- **Role stability through cuts.** If OCCT renumbers faces after a boolean, role mapping by the hole's own history
  (`BRepAlgoAPI_Cut` `Modified`/`Generated`) is needed. Step 2 finds out before chamfer and delete build on it.
- **Face counts.** Upstream's oracle `faces` now come from solidcore, which (like OCCT) keeps a through-hole as one
  cylindrical face with a seam, where truck used two halves. So `faces: 8` for case 84 should match OCCT; check it first.

## Not in this slice

Threaded, clearance and counterbored holes; parameter folders, favourites,
comments and configurations; Drawing acceptance (W23a's drawing half: upstream has not built it).

## Effort

Steps 1–4: human L / CC M. Step 5: human L / CC M on its own. Step 6: human M / CC S.
