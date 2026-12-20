# Plan scans to sketches: SVG import, canvases, tracing, a compute bridge, emboss and engrave

**Status:** P0 to P9, P11 and P12 built, 2026-12-14 (PR #47); P10 is planned only. Not yet run: Vectorize against a
live Unlimited-SVG endpoint (the providers are tested against recorded answers; the owner deferred the live run on
2026-12-14). Owner request of 2026-12-13: port upstream's SVG import, canvases and canvas
tracing; position a background image behind a sketch; convert plan scans with Baidu's Unlimited-SVG model through a
Hugging Face endpoint or a local bridge; filter the clutter out of an imported SVG; emboss any closed shape and engrave
along lines with a rotationally symmetric tool; fuzz the SVG importer; plan a three-view-to-solid mode. The upstream
reference was the pin `54dafd85` for P0 to P6; the booleans branch (P7) moved the pin to `0d753a90` (solidcraft
0.63.0), P0 to P6's ledger rows were read again at it when that branch was merged in, and later steps port from it. Owner decisions of the same day: the HF Endpoint and HF Space routes (not fal.ai),
booleans ported before emboss and engrave, one commit per step.

## Steps

| Step | What | Size | Waits for |
|---|---|---|---|
| **P0** | `canvas.*` into the ledger's scope (`canvas.decal` stayed out until appearances; P11 brought it in); this plan; TODOS | S | nothing |
| **P1** | `sketch.insert_svg` and `sketch.drawing_bounds` (SVG, then DXF with `sketch.insert_dxf`), the Insert SVG and Insert DXF dialog with its filter set | L | P0 |
| **P2** | SVG fuzzing: generated and mutated SVG through the parser and `sketch.insert_svg` | M | P1 |
| **P3** | Canvas core: `canvas.insert`, `.edit`, `.frame_sketch`, `.calibrate`, `.straighten`, `.delete`; the image as a project asset | L | P0 |
| **P4** | Canvas UI: the image drawn under the sketch, placing it (click to place, live Edit card, drag, Calibrate and Straighten tools), a Browser row | L | P3 |
| **P5** | `canvas.to_sketch`: the non-AI tracer, whole picture or picked colour regions | M | P3 |
| **P6** | The compute bridge and Unlimited-SVG: HF Endpoint, HF Space and local-bridge providers; Vectorize Canvas feeding the P1 dialog | L | P1, P4 |
| **P7** | Booleans: `solid.combine` and `solid.extrude`'s `operation` (`join`, `cut`, `intersect`) with `targets`. Its own PR from `main` (branch `ungerik/solid-booleans`, owner, 2026-12-13), so other branches can use it first; P8 and P9 build on it once it is merged | L | nothing |
| **P8** | `solid.emboss`: closed sketch profiles raised or sunk on a planar face, then (2026-12-14) wrapped round a cylinder wall | M | P7 |
| **P9** | `solid.engrave` (NuoCAD's own): a revolved tool shape swept along sketch curves and cut | M | P7 |
| P10 | Three views to a solid (planned below, not built in this round) | L | P3, P7 |
| **P11** | `canvas.decal` (owner, 2026-12-14, after P0 left it out): an opaque image on a body's flat face, landed as a `canvas.insert` step that names the face by its step and role; `canvas.insert` takes a face by a point too; the viewport draws a picture on a face itself on the face alone | M | P4, P7 |
| **P12** | `solid.extrude`'s extents (owner, 2026-12-14): taper, Through All, Two Sides and To Object, in the command, the Extrude dialog and its arrows | M | P7 |

Each step lands with its tests, its ledger rows and a CHANGELOG line naming the pin (AGENTS.md).

## P1: SVG import and its filter set

Upstream's `sketch.insert_svg` (`crates/engine/src/cmd/sketch_import.rs:42`, parser `crates/io/src/svg.rs`) takes
`path | text`, `at`, `scale | width | height`, `dpi`, `size_from`, `angle`, `align`, `tolerance`, `simplify`, `fixed` and
`plane`, and adds lines, arcs, circles, ellipses and splines to the open sketch (or a new one). NuoCAD's core reads no
files, so `path` is refused as `sketch.export_dxf` refuses it; the app reads the file and sends `text`.

**The filter set is NuoCAD's own and lives in the app, not in the command.** The dialog parses the file once,
sorts its drawable elements into classes, and shows each class with its count and a toggle over a live preview:

| Class | How it is told | Default |
|---|---|---|
| Text | `<text>`, `<tspan>`, `<textPath>` | off |
| Images | `<image>` (never geometry) | off, not switchable |
| Hidden | `display:none`, `visibility:hidden`, zero opacity, inside `<defs>`/`<clipPath>`/`<mask>` | off |
| Fill only | a filled shape with no stroke (solid fills, poché, hatch blocks) | on |
| Hatching | runs of short, parallel, evenly spaced segments; `<pattern>` fills | off |
| Arrowheads and ticks | tiny closed triangles and short strokes at a line's end (dimension clutter) | off |
| Tiny | an element whose bounds are under a size the user sets (default 0.5% of the drawing) | off |
| By colour | one row per stroke colour | on |
| By layer | one row per top-level `<g>` (its `id`, `inkscape:label` or `class`) | on |

Clicking an element in the preview toggles it alone. The dialog then removes what is off and sends the remaining
SVG as `text`, so the log records exactly the geometry that was inserted and `sketch.insert_svg` stays upstream's
command. An agent filters the text itself before it calls the command; a read command that reports the classes can
follow if agents need one.

**DXF (`sketch.insert_dxf`, upstream `crates/io/src/dxf.rs` at `0d753a90`).** The same command shape without `dpi` and
`size_from: viewbox`; a binary DXF comes as base64 in `text`. The same dialog opens for a `.dxf` (no Resolution or Size
from row) with the same classes where they apply (`src/sketch/dxfFilter.ts`): TEXT, MTEXT, ATTRIB and ATTDEF are Text;
IMAGE and WIPEOUT Images; a layer that is off or frozen, an invisible entity or paper space Hidden; SOLID, TRACE and a
solid HATCH Fill only; a patterned HATCH Hatching; DIMENSION, LEADER, MULTILEADER and TOLERANCE go with Arrowheads and
ticks. The colour rows are the ACI number (BYLAYER read from the LAYER table) or the true colour, and the layer rows the
DXF's layers. OK cuts the entities that are off out of the text with the records they own (a POLYLINE's VERTEXes, an
INSERT's ATTRIBs). `tests/dxf-fuzz.test.ts` fuzzes the reader, the filter and both commands as P2 does for SVG.

## P3 and P4: canvases

Upstream's `canvas.*` (`crates/engine/src/cmd/sketch_canvas.rs`, `crates/doc/src/canvas.rs`) places a PNG or JPEG on a
plane: centre, width in mm, angle, opacity, flip, name, visible, locked, and an anchor that ties the image's corners
to sketch points (`canvas.frame_sketch`), so dimensions and constraints place and stretch it.

- **The image is a project asset.** `src/project/container.ts` stores binaries as `assets/<sha256>.<ext>`; the
  `canvas.insert` entry names the asset by its hash, so a picture on three planes is stored once and no log entry
  carries megabytes. Upstream's `path` is read by the app, which adds the asset and sends its name. An SVG given as a
  canvas (upstream's `canvas_svg.rs`) is drawn into a PNG by the app before it is stored.
- **Canvas steps build no geometry**: replay skips them and a geometry fingerprint ignores them, but a replayed
  session still shows the image.
- **Positioning (P4).** Insert Canvas places with one click on a body face (by its step and role, so the canvas
  follows the face), an origin plane or the open sketch's plane, the image drawn under the pointer first; the Edit
  card shows each change at once and lands them as one `canvas.edit` when it closes (one undo step per opening);
  dragging the image on its plane (a `canvas.edit` of `center` on release, or the card's centre while it is open),
  Calibrate (pick two points, type their true distance) and Straighten (pick two points along a line), Frame Sketch
  for constraint-driven placement, and a Browser row to hide, lock and delete (Delete sends `selection.delete`, a
  locked canvas kept). The image is drawn under the sketch overlay, see-through at its opacity.

## P5: the tracer

`canvas.to_sketch` (`crates/engine/src/cmd/canvas_sketch.rs`) reduces the image to 512 px, splits ink from background
(Otsu), finds outlines with marching squares, simplifies them, and writes lines and cubic splines; `at` traces only
the colour regions picked. It traces the edges of ink, not the middle of a stroke, so a thin wall line comes out as a
thin closed loop: it suits silhouettes, logos and filled regions. Plans go through P6.

## P6: the compute bridge, and Unlimited-SVG through it

### Heavy local software in general

NuoCAD will call software too heavy for the browser: Unlimited-SVG (a 3B-parameter model on an NVIDIA GPU) now, and
for Wingwright aerodynamic analyses and optimisations (AeroSandbox, a Python stack: VLM, AeroBuildup, NeuralFoil and
its optimiser; later perhaps XFOIL, AVL or a CFD code). The design:

1. **One interface in the app, `ComputeHost`**: `run(task, {signal, onProgress}) → result`. A task has a kind
   (`svg.vectorize`, later `aero.polar`, `aero.vlm`, `optimize.run`) and JSON input plus binary attachments. The app
   never knows where a task runs.
2. **Results that change the design are data in the log.** The SVG an image became, a polar a solver computed: each is
   recorded (inline or as a project asset) in the step that uses it. Replay never calls a model or a solver, so a
   design opens and replays the same offline and in tests (design.md: "the log stores resolved operations").
3. **Three transports behind the one interface:**
   - **Direct HTTPS to a cloud endpoint**, from the browser: the HF Endpoint and HF Space providers. Only where the
     endpoint allows the app's origin (CORS); otherwise through the bridge.
   - **The local bridge, `nuocad-bridge`**, a small Node/Bun process on `127.0.0.1`. It is the helper design.md
     already plans for local MCP ("Local MCP in browser and Electron"), given a second role: MCP relay and compute
     host in one process, one install, one pairing. A browser cannot start processes, reach a GPU, or (without
     prompts and CORS on the far side) talk to an arbitrary localhost server; the bridge can. Its rules are design.md's:
     loopback only, the configured web origin only, a short-lived pairing code, then a bearer token. Its job API:
     `POST /v1/jobs` (kind, input) → id; `GET /v1/jobs/:id/events` (server-sent progress and the result);
     `DELETE /v1/jobs/:id` (cancel). Adapters, set in the bridge's own config file: `openai-chat` (forwards to an
     OpenAI-compatible server such as a local `vllm serve baidu/Unlimited-SVG`) and `subprocess` (runs a configured
     command with JSON on stdin and progress and result on stdout, which is how a Python AeroSandbox runner plugs
     in). A queue per adapter keeps one GPU job at a time; results stay fetchable for a while after a page reload.
   - **Electron**: the same `ComputeHost` module runs in the main process and spawns local programs itself; the
     renderer reaches it over the narrow preload IPC design.md describes. No port and no pairing. Not built until the
     Electron edition exists; the module is written so it can move there unchanged (no browser or Bun globals in it).
4. **Secrets stay on the device.** An HF token is kept with the Preferences in the browser's storage, never in a
   project file, a log entry or a recorded session; with the bridge, keys live in the bridge's config.

### Unlimited-SVG

`baidu/Unlimited-SVG` (Hugging Face; built on DeepSeek-OCR, mixture of experts, about 0.5B parameters active per
token, BF16 on an NVIDIA GPU). The prompt is `<image> SVG:`; greedy decoding (temperature 0 to 0.3 for CAD and
diagrams); up to 30,000 output tokens. Its examples pad the image to a 2048 × 2048 grey (127, 127, 127) square,
long side 2048, centred.

- **Providers.** *HF Endpoint*: a dedicated Inference Endpoint the user deploys with vLLM; NuoCAD posts to its
  OpenAI-compatible `/v1/chat/completions` with the HF token. The same client serves a local vLLM through the bridge.
  *HF Space*: the public demo Space through the Gradio HTTP API, with the HF token for the ZeroGPU quota; free, queued,
  and liable to change. Hugging Face has no serverless route for this model (2026-12-13).
- **Pipeline.** Pad the canvas image as the model's examples do → call → extract `<svg>…</svg>` → remove repeated
  element ids → map the 2048 square back to the image (undo the pad and the scale) → the P1 dialog with its filter
  set → `sketch.insert_svg` with `at`, `width` and `angle` from the canvas placement, so the drawing lands on the
  picture. The model's SVG is what the log records.
- **Detail.** A plan's long side becomes 2048 px: an A1 sheet is about 0.4 mm of paper a pixel, enough for walls, not
  for small lettering.

### As built (2026-12-13)

[docs/compute-bridge.md](../compute-bridge.md) describes the providers, the bridge (security model, API, config, a local vLLM, subprocess
adapters) and the Electron path. Where the build differs from the above:

- **The model's square.** The model writes its drawing in a `viewBox="0 0 1024 1024"` square for the 2048 px one, with
  a white background path over all of it. The pipeline reads the size from the answer's root and maps that square
  back; it does not assume 2048.
- **Placement.** Not `width` but `scale` with `size_from: "viewbox"` and `align: center`, from the canvas's quad
  (its world corners, so an anchored canvas follows its anchor sketch); a flipped canvas's mirror is written into the
  SVG, and a sheared frame writes its whole map there (`align: origin`). The new sketch is made on the canvas's own
  plane (an explicit origin and axes, which the Insert SVG dialog now takes as a plane); an open sketch on another
  plane is refused.
- **Cropping the padding** is done by the filter: what lies wholly on the padding and the model's background start
  switched off (picks), so the person can switch them back, rather than being cut out of the text.
- **The HF Space** is `akhaliq/Unlimited-SVG-ZeroGPU`, through its own Gradio endpoint `/generate`, not the generic
  predict API: upload, then a call whose server-sent events stream the drawing. One call gets about 120 s of GPU; a
  longer drawing is continued across calls by sending the text so far.
- **CORS** does not block the browser: the Endpoints proxy and `*.hf.space` both allow any origin with
  `Authorization`. A host that does not is reported as a network error that suggests the bridge.
- **The bridge** listens on design.md's port 8765 (`/mcp` answers 501 until the relay is built), allows the dev and
  preview origins by default (the hosted origin was then added in its config, there being none yet; since 2026-12-20 the
  default list holds `https://nuocad.com` too, docs/compute-bridge.md), and keeps paired tokens
  as SHA-256 hashes in `~/.config/nuocad/bridge-tokens.json`. `aero.*` runs only through the bridge's subprocess
  adapters; the cloud providers refuse it.
- **No new log command.** The log records the `sketch.create` and `sketch.insert_svg` that Insert SVG's OK makes,
  with the SVG text; the vectorize call is not a step.

## P7 to P9: booleans, emboss, engrave

- **P7.** Upstream's `solid.combine` (`target`, `tools`, `operation: join | cut | intersect`, `keep_tools`) and
  `solid.extrude`'s `operation` and `targets`, which NuoCAD's overlay lists as `rejectedModes` today. The kernel seam
  gains a boolean (`BRepAlgoAPI_Fuse`, `_Cut`, `_Common`); face and edge roles of a boolean's result follow upstream's
  naming.
- **P8.** Upstream's `solid.emboss` (`crates/engine/src/cmd/features_more.rs:61`): `sketch`, `profiles?`, `depth`,
  `mode: emboss | deboss`, `targets?`, `face?`, `offset_x?`, `offset_y?`, `angle?`. Any closed profile, a logo or text
  or a plate outline, is raised onto the face or sunk into it. Planar faces first; cylinder walls and tangent rings
  are refused with a typed error until they are ported, and the ledger row says so. **As built (2026-12-14):** cylinder
  walls are ported (upstream's `emboss_cylinder_at`: the profiles wrapped round the wall, the handles dragging them
  round it); tangent rings, other curved faces and walls that are not a rectangle in angle and height are still refused.

  **Handles (owner request, 2026-12-13).** The dialog's move marker and turn ring port upstream's
  `place_gizmo/emboss.rs` for flat faces and no face. The depth arrow is NuoCAD's own: upstream's Emboss has no arrow.
  It is the Extrude arrow at a scale of 10 (drawn 10 times the depth, a tenth of the drag rate, a 10 times finer snap
  step), and it flips Emboss and Deboss past the face as Extrude's distance goes negative past its plane.
- **P9.** `solid.engrave` is NuoCAD's own (upstream has none). It cuts along sketch curves, open or closed, with a tool
  shape that is rotationally symmetric about the face normal: `tool: {shape: "v", angle, depth} | {shape: "ball",
  diameter, depth} | {shape: "flat", diameter, depth}`. The cut is the tool's cross-section swept along each chain
  with its binormal held on the face normal (`BRepOffsetAPI_MakePipeShell`), united with the tool's solid of
  revolution at each chain's ends and sharp corners, then cut from the target. A V tool with a depth makes a V-carve;
  a ball tool makes a round-bottomed groove. Params: `sketch`, `curves?` (default every drawn curve), `tool`,
  `targets?`, `face?`.

  **As built (2026-12-13).** Each curve (each Bézier piece of a spline or an ellipse) is swept on its own rather than
  each chain whole, and the pieces are united with the stops' solids of revolution: the same solid, and a failure stays
  with one piece. The section rises straight above the face at the groove's half width, so every tool's least bend
  radius is that half width; a tighter bend is refused at landing with the curve, the place and the radius rather than
  cut from dense tool solids (a sweep that folds over itself is invalid, and the union of copies was not robust enough
  to stand in for it). A free-form piece the kernel will not sweep is cut in halves and swept again, down to
  sixteenths. With `face` the sketch must be parallel to the face (the curves are laid on it along the sketch's normal);
  a curved face, or a sketch tangent to a cylinder wall without one, is refused as not ported, as emboss refuses it.
  `tip_diameter` gives a V a flat tip. NuoCAD's own commands get a convention (porting guide §4 rule 11,
  `src/ops/own-commands.ts`).

## P10: three views to a solid (plan)

**Goal:** from a three-view drawing (front, top, side), placed as three canvases on the XZ, XY and YZ planes and
traced or vectorised into one outline sketch per view, make a first solid.

**Mode A, the visual hull (any part).** Extrude each view's outline through the whole model along its view
direction, then intersect the three bodies (`solid.combine`, `intersect`). The result holds every point that lies
inside all three silhouettes: right for prismatic parts, boxy for doubly curved ones, and blind to concavities that
no view shows (a pocket seen from no side). Holes and pockets that a view does show become ordinary cuts afterwards.

**Mode B, stations (bodies such as fuselages, pods and nacelles).** Read, at stations along the length, the width
from the top view and the height and centre line from the side view; make a cross-section at each station
(an ellipse, or a superellipse as Wingwright's bodies use, the front view giving its exponent); loft through them.
Smooth bodies come out smooth, which mode A cannot do. Needs `solid.loft` (surfaces plan, S3).

**How it is built.** No new geometry command: a guided mode in the app that emits ordinary steps (`sketch.*`,
`solid.extrude`, `solid.combine`, later `solid.loft`), each with its intent, through the registry's `build` hook, so
the result is an editable history and replays without the mode. It checks the views against each other first:
the same scale (the calibration lengths), the same extent where two views share an axis (front and top share the
length, front and side the height), and the datum lines aligned (canvas Frame Sketch anchors). It reports the
mismatch in mm rather than guessing.

**Where an agent helps.** Telling the three views apart on one sheet, dropping dimension lines and lettering, and
picking stations where the outline bends (docs TODOS: "Reference image behind a sketch", the agent note).

**Order.** After P3 (canvases) and P7 (intersect): mode A first, mode B with the loft port.
