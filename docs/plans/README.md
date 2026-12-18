# Plans

Every plan and findings document in this folder, with what it covers in the words a request would use. Read this
list before planning a feature: the owner's earlier requests live in these files (the chats they came from may be
gone), and a new idea is often the next part of a plan below. A new plan gets its line here in the commit that adds
it; `scripts/check-port-docs.sh` fails while a file in this folder has no line.

| Plan | Covers | Status |
|---|---|---|
| [2026-10-18-solidcraft-port-plan.md](2026-10-18-solidcraft-port-plan.md) | porting solidcraft by guide: the porting guide, ledger, sync script, catalogue, pilot slice | approved 2026-10-19; built |
| [2026-11-14-workshop-plate-slice.md](2026-11-14-workshop-plate-slice.md) | a workshop plate made and changed by hand: holes, chamfer, delete, parameters | proposed, not started |
| [2026-11-18-construction-replay.md](2026-11-18-construction-replay.md) | recording and replaying how a design was built as logical steps (fast for tests, recorded time, evenly spaced for demos); the project file (`.nuocad` zip); session track (camera, pointer, dialogs); voice notes and audio recordings on replay steps, narrated tutorials, Export Video; feature demos per feature group with a gallery and Take over | replay, project file and voice notes built 2026-11-18; feature demos planned 2026-12-13, D1 (the demo corpus), D2 (the generated track, captions) and D3 (the gallery), D4 (Take over, the demo banner) and D5 (six demos covering every command) built |
| [2026-11-18-extensions-mesh-assemblies.md](2026-11-18-extensions-mesh-assemblies.md) | extension SDK and steps, mesh bodies, components and assemblies, part libraries (kinds, records, swaps, mating features); design properties in exports (3MF metadata beyond upstream's, dates, SPDX licences, STEP product data); Wingwright Studio on NuoCAD | in progress (E1, M1, S1 built; M4 built for STL and 3MF 2026-12-16; C1 components, K4 `solid.hole` and L6 `sketch.sweep` built 2026-12-18; design properties in exports: candidates await the owner's decision) |
| [2026-11-21-agent-interface.md](2026-11-21-agent-interface.md) | the MCP agent interface derived from one command registry | stage 1 built; later stages outlined |
| [2026-11-21-remote-runtime-findings.md](2026-11-21-remote-runtime-findings.md) | the CAD runtime on a server beside the in-browser runtime; a native kernel | findings only |
| [2026-11-22-mcp-library.md](2026-11-22-mcp-library.md) | the MCP support as a library an embedding app picks from and extends | decided; mostly built |
| [2026-12-07-shell-redesign.md](2026-12-07-shell-redesign.md) | following upstream's redesigned UI shell, icons and palette | decided 2026-12-07; stage 1 (assets and tokens) built |
| [2026-12-07-surfaces.md](2026-12-07-surfaces.md) | surface bodies, `surface.thicken`, revolve, loft and sweep | draft; S1 and S2 in progress |
| [2026-12-13-plan-scans.md](2026-12-13-plan-scans.md) | plan scans to sketches: SVG and DXF import with a clutter filter, canvases (a background image placed, calibrated, straightened, traced, a decal on a face), vectorizing a scan through a compute bridge (Unlimited-SVG on Hugging Face or a local bridge), emboss and engrave, extrude extents (taper, Through All, Two Sides, To Object); three views to a solid | P0 to P9, P11 and P12 built 2026-12-14 (PR #47); P10 (three views to a solid) planned only |
| [2026-12-13-ui-port-backlog.md](2026-12-13-ui-port-backlog.md) | upstream UI commits triaged at `0d753a90`, waiting to be ported | backlog |
| [2026-12-16-clearance-requirements.md](2026-12-16-clearance-requirements.md) | clearance and interference checks between bodies (`inspect.clearance`, `inspect.interference`, a directional gap); requirements in the log that are checked again on every replay (minimum gaps, fit bands, tolerance allowances, intended contact), never weakened silently, and warned about before an export | decided 2026-12-16, Q3 revised 2026-12-18; R0 (plan, design.md), R0 to R6 built (the inspect reads, the `requirement` entry and its evaluation, the weakening guard, upstream's intended contacts, notices and the export warning, the Interference dialog and the Requirements folder) |

Outside this folder, read these too when a request touches them:

- [`../design.md`](../design.md): NuoCAD's product design (approved 2026-07-31): the phases, the log as the document, the
  knowledge library, Wingwright Studio's move onto NuoCAD.
- [`../solidcraft-porting-guide.md`](../solidcraft-porting-guide.md): how a port iteration works and the milestone
  roadmap (§16) every plan above names.
- [`../../TODOS.md`](../../TODOS.md): the backlog; each plan above has an entry there with what is left.
- Wingwright Studio's half of the extensions plan: `docs/studio-on-nuocad-plan.md` in `ungerik/WingwrightStudio`.
