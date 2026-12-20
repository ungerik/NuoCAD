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
| [2026-12-18-agent-views.md](2026-12-18-agent-views.md) | an agent working in the user's open tab: screenshots with labelled faces, edges and sketch entities, camera and named views, the user's selection, highlighting entities for the user; the agent's own canvas and camera; the relay through `nuocad-bridge`; an MCP debug window showing every call, reply and picture; label tables and a headless renderer as test oracles; MCP sessions exported as regression tests; cancel and pending for long calls, UI input (clicks, drags, keys) for tests, a port discovery file, a headless session that moves to the live tab | decided 2026-12-19; GATE-LOCAL-BRIDGE, V0 (the relay into the open tab), V1 (the MCP debug window), V2 (pictures: `screenshot` from the agent's own camera) and V3 (pointing: cameras, the selection, pick, highlight, labels, `userView`; named views and `agent_cursor` left), V4 (headless views: the software renderer, view tools in `nuocad-mcp`, view reads in calls files, Export as a calls file) and V5 (the sketch-plane picture, `compare_picture`, the renderer parity test) done; spec of stage 6 of the agent-interface plan |

## Research and decisions outside this folder

Much of what was researched and decided lives outside the plans, in long documents whose titles do not say what they
hold. Find a request's topic here before planning: a section marked *(Decided <date>)* is a decision, and a plan
that departs from it says so in its open decisions and asks the owner.

| Topic, in the words a request would use | Where | What it holds |
|---|---|---|
| MCP for an agent working in the open app: the local bridge, the browser tab, Electron, pairing, loopback, Local Network Access | [`../design.md`](../design.md) "Local MCP in browser and Electron" | *(Decided 2026-10-15, link amended 2026-12-19)*: the open UI runs the CAD and the MCP handlers; web: a bridge on `127.0.0.1:8765` relaying to the tab over the tab's outbound link (a fetch stream down and POST up, after GATE-LOCAL-BRIDGE; `scripts/gates/local-bridge/`); Electron: an MCP listener in the main process, preload IPC; one executor per document; client setup |
| Building the MCP bridge, Electron MCP, agent readback, document sync: the gates and milestones | [`../design.md`](../design.md) "Next Steps" | GATE-LOCAL-BRIDGE (passed 2026-12-19), LOCAL-BRIDGE (built as V0 of the agent-views plan), ELECTRON-MCP, MCP-READBACK, DOCUMENT-SYNC |
| Renders, screenshots or pictures for an agent; how an agent checks a design | [`../design.md`](../design.md) "Premises" (premise 6), [`../cad-landscape.md`](../cad-landscape.md) "Approaches to the hard problems" (Verification) | renders alone cannot resolve dimensional error: an agent gets renders *and* exact measurements (ModelRift: renders "caught nothing that mattered") |
| An embedded chat in the app, Pi, agent harness | [`../design.md`](../design.md) "Distribution Plan" and the harness paragraph under "Local MCP in browser and Electron" | Pi later, beside the renderer, without MCP; Claude API mechanisms kept for then |
| The MCP contract: tools, annotations, errors, entity references, batch | [`../cad-api.md`](../cad-api.md) §2 to §6 | `intent`, `expected_revision`, `operationId`; results and errors as values; `(stepId, index, role?)`; MCP exposure |
| MCP as a library, an MCP server of your own, agent tools without MCP | [`../library.md`](../library.md) "Agent tools", "An MCP server of your own"; [`2026-11-22-mcp-library.md`](2026-11-22-mcp-library.md) | `nuocad/mcp`, `nuocad/mcp/server`, extensions |
| The local helper for heavy work and for local agents, its pairing and Electron variant | [`../compute-bridge.md`](../compute-bridge.md) "nuocad-bridge", "MCP relay", "MCP debug window", "Electron" | `nuocad-bridge`: pairing, Host and Origin checks, the MCP relay into the open tab (`/mcp`, `/v1/tab/*`), the MCP debug window (`/debug`); Electron's main process holding the tokens |
| A runtime on a server, MCP as a server endpoint, a WebSocket transport | [`2026-11-21-remote-runtime-findings.md`](2026-11-21-remote-runtime-findings.md) | findings: what a server runtime takes |
| What upstream solidcraft does: its MCP server, control protocol, browser API, agent skills, build versus wrap | [`../solidcraft-investigation.md`](../solidcraft-investigation.md) §9 to §13, §17 | upstream read at `f9342aa8` with `file:line` evidence |
| Other CAD tools, competitors, AI CAD projects, benchmarks | [`../cad-landscape.md`](../cad-landscape.md) | the field as of 2026-10-14 |
| The document: log entries, entity ids, replay, units, requirements, evaluations | [`../design.md`](../design.md) "The Document Specification" | *(Decided 2026-09-04)* sections |
| The product: phases, the knowledge library, Wingwright Studio's move onto NuoCAD | [`../design.md`](../design.md) (approved 2026-07-31) | premises, approaches, success criteria |
| How a port iteration works, the milestone roadmap | [`../solidcraft-porting-guide.md`](../solidcraft-porting-guide.md) (§16 the roadmap every plan names) | |
| What is left of each plan | [`../../TODOS.md`](../../TODOS.md) | the backlog |
| Wingwright Studio's half of the extensions plan | `docs/studio-on-nuocad-plan.md` in `ungerik/WingwrightStudio` | |

A new research or findings section outside this folder gets a row here in the commit that adds it.
