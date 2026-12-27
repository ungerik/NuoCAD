# Section Analysis: cutting the view open

Status: built 2026-12-27 from solidcraft `0b976da3bc2406ccde5b057f049805e1a13a8ab6` (`crates/engine/src/cmd/section.rs`,
`crates/doc/src/saved_sections.rs`, `crates/ui-egui/src/dialogs.rs` Kind::Section, `crates/ui-egui/src/viewport_details.rs`, `crates/viewport/src/hatch.rs`). What is
left is in `TODOS.md`, "Section Analysis: what is left".

## What it does

A Section Analysis cuts the model open in the view with up to six planes, to see inside. Each plane hides what lies on the
side its normal points to. Only what every plane keeps is left. Two planes at right angles through the axis of a
cylinder leave a quarter of it.
No body changes. A slice keeps only a slab about its plane and counts as two planes. The cut faces are closed and hatched,
and parts that touch differ in the hatch's colour or direction.

- **By hand:** SOLID › INSPECT › Section Analysis, or Section View on a plane or flat face. The dialog has the plane, Distance,
  X Angle, Y Angle, what to keep and Hatch lines. An arrow and two rings in the view set the numbers too. The view
  is cut as they change. Right-click a cut face to edit its plane. Turn Off Section View in that menu removes only
  that plane. The same command on the Analysis folder removes all planes from the view.
- **Save** adds the new plane to the view and saves it with the hatch setting as a section of its own (`Section 1`,
  `Section 2`, …). The dialog stays open for the next plane. To keep them together, enter a name under Saved sections
  and click **Save as…**. This saves the whole current section, including hidden planes.
- **The browser's Analysis folder** lists saved sections and any planes in the current section that belong to none
  of them. Click the eye or press V on a row to show or hide it. F2 renames a saved section.
- **The label over the view** says where the first visible plane cuts. Click it to type the numbers on a card.
  If the plane belongs to a saved section, each edit updates that saved section.
- **While a sketch is open:** Slice in the sketch palette cuts the view at the sketch's plane.
- **For agents:** `inspect.section`, `.save`, `.show`, `.list`, `.rename`, `.delete` and `.measure`; `screenshot` and the
  live 3D view in a chat show the section, and `screenshot`'s `section` cuts one picture alone. Slice is
  `sketch.options {slice}`.

## How it is built

**What is saved.** As upstream, and it agrees with NuoCAD's split between view data and design data:

| | Kind of data | Undo | Saved with the design | Where |
|---|---|---|---|---|
| The section on show | view state, one for everybody at the design | a step of its own | no: a design opens uncut | `src/ops/sectionHistory.ts` |
| A saved section, by name | design data | a step of its own | yes, as a step of the log | `applySectionStep` in `src/ops/section.ts` |

A change of the section on show alone leaves the design's revision unchanged. The runtime counts these changes
beside the revision (`changeKey`), so other clients of the design hear of them. The view history keeps up to 5,000
changes. A change that also saves a section goes back with its log entry. Undo and Redo take a batch as a whole.

**The cut is made on the display meshes** (`src/view/section.ts`), where upstream clips each pixel. A cut mesh keeps the
numbers of the whole mesh's faces and edges, those cut away being empty. So the viewport, the software renderer, picks,
labels, highlights and the chat's 3D view all follow the cut, and nothing cut away can be picked. A click on a cut face
selects its body except while editing a sketch. The cut face has no face reference a step could use.

**`inspect.section.measure` reads the exact faces,** not the meshes (`sectionRegions` in `src/kernel/replicad.ts`).

**Slice** is an option of the open sketch and wins over the section on show while the sketch is edited (`designSection` in
`src/view/section.ts`, the one place that says what cuts the view). Its cut is always hatched.

**The card** (`src/ui/section/card.ts`, `SectionStatus.tsx`) sends an `inspect.section` edit for each field left or
confirmed with Enter, one after another, each an undo step.

**A replay** gets the section on show from the session track (`section` events in `src/ui/track.ts`), since no step of the
log holds it. The recorder writes them, and so does a demo's generated track (`src/runtime/demo-track.ts`). An older app
skips these events but refuses a log with saved section commands it does not know. A replay leaves the open design alone
(`src/ui/section/replayed.ts`). The gallery's picture of a demo is cut by the last section of its track.

**An agent's picture in the app with a section of its own** draws the face highlights and decals cut the same way (`cut` of
`DrawnOn`, `src/ui/viewport/scene.tsx`). The label placement code treats the cut face as opaque even on a faded body.

**The dialog's preview** runs the same functions as the command. Save sends `inspect.section` with `save`.
When editing a saved plane, Save updates that section. If several sections share the plane, `savedOf` in
`src/ui/section/dialog.ts` prefers the one on show exactly as saved. The dialog follows the original save step
(`savedSections[].step` in `get_state`) through renames and Undo. If saving would lose the section's other planes,
the dialog explains why and disables Save. If an agent retracts the original save while the dialog is open,
Save creates a new section instead.

## Where NuoCAD differs from upstream

- `measure` takes hidden bodies too when it is given no names: which bodies are hidden is the open tab's to know.
- Coordinates go up to 1e6 mm (upstream 1e9), and `null` is refused where a value belongs.
- Construction plane names are case-sensitive. Origin plane names such as `XY` still work in either case.
- `hide` and `show` each take at most 24 plane ids. `inspect.section.measure` takes at most 10,000 names in
  `bodies`. A `normal` must have three finite components and be nonzero. Its length has no upper limit.
- A section changed while Edit Sketch is open is an undo step of its own. In the app the command waits until the sketch
  is finished.
- An edited plane that was given by a point keeps that point, and the dialog says which origin plane it is parallel to.
- Moving one plane of a saved section keeps the others. This applies on the card, in the dialog and for an agent's
  `inspect.section` with `replace` and `save`. Upstream's saved section has the moved plane alone after that.
- `screenshot`'s `section` is NuoCAD's (upstream has it as an option of its command line).
- The status item's card has an Edit Section Analysis button that opens the dialog. Opening any dialog closes
  the card and disables the label until the dialog closes. Upstream lets you use the card alongside a dialog.

One thing on the card is upstream's and may surprise: Distance counts along the normal whose first part that is not zero is
positive. So a typed angle can turn "12 mm" into "-12 mm" while the plane stays where it is.
