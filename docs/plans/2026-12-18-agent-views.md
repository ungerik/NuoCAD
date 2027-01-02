# Plan: agent views in the open app, the MCP debug window, and views as test oracles

Written 2026-12-18 from the code at `41425aec`, line references checked again at `9dbc231c`, solidcraft pin `b01cd951`. Status: **decided 2026-12-19**; GATE-LOCAL-BRIDGE and V0 (the relay) done the same day, V1 (the debug window) and
V2 (pictures: the view endpoint, the agent canvas, `screenshot`) and V3 (pointing: moving a camera, the selection,
`view.pick`, `view.highlight`, labels for faces, edges and sketches, the `userView` counts) on 2026-12-20, V3 without
the named views and `agent_cursor`, which are left for ports of their own, and V4 (headless views: the software
renderer, the view tools in `nuocad-mcp`, view reads in calls files, Export as a calls file) the same day, and V5 (the
sketch-plane picture, `compare_picture`, the renderer parity test) too, and V7 (long calls: `pending`, `cancel`,
`running`, `Busy`), V8 (UI input: the `ui` tool, input steps in calls files), V9 (the port file and the port range) and V10 (headless to tab: the bridge's own headless runtime, `nuocad-mcp`'s
auto mode) the same day, as the owner asked on 2026-12-20 (all planned steps not waiting for other work), and V6 (Electron) on the
electron-edition plan's branch that evening, as its step EL6, once #69 was in `main`. V11 (the live 3D view in the chat, an
MCP App, with the agent's highlights and the user's picks) added and built 2026-12-23 at the owner's request. V12 (asking
the user to pick geometry or set a value in the app, and events for what the user does, by the MCP Events extension)
added and built 2026-12-27 at the owner's request.
This is the spec of stage 6 of `2026-11-21-agent-interface.md` ("Vision and shared pointing": a render with entity ids
drawn on it; reading the user's selection and highlighting entities, when a UI is attached), widened by the owner's
requests of 2026-12-18:

- The agent works in the browser tab or Electron window the user has open, which the user sees and works in too. A
  headless agent comes later.
- An **MCP debug window**: a separate browser window that shows the renderings and the data available to an MCP
  client.
- The views and data serve debugging and tests as well as agents.

## Summary

- Today an agent can change a design and read it as JSON, but cannot see it. No MCP tool returns a picture, moves a
  camera, or knows what the user has selected (`src/mcp/tools.ts`). When the plan was written the relay that lets an
  agent work in the open tab was not built (`nuocad-bridge` answered `/mcp` with 501); V0 built it.
- The camera, the canvas, the selection and the sketch overlays live in the tab's UI thread (`src/ui/viewport/camera.ts`,
  `src/ui/store.ts`), not in the CAD worker the MCP tools talk to. So the plan adds a second endpoint beside the runtime
  protocol: **the view protocol**, answered by the UI.
- Upstream's names are kept: a `screenshot` tool, and the `view.*` commands (`view.apply`, `view.save`, `view.fit`,
  `view.pick`, `view.list`, `view.home`), all `not_started` in the ledger today.
- The tools run in the tab (design.md, "Local MCP in browser and Electron", decided 2026-10-15): the MCP endpoint
  only forwards. Electron's main process is that endpoint for the desktop edition; for the web edition it is the local
  `nuocad-bridge` (owner, 2026-12-19). The forwarder stays free of anything bridge-specific, so the NuoCAD server can
  host it later.
- **The agent looks through its own canvas** (owner, 2026-12-19): an offscreen renderer in the tab with a camera of
  its own, so the agent takes any view it wants without moving the user's. It moves the user's view only to show its
  work, for instance when what it builds leaves the user's frame; every mutation's reply says whether the changed
  entities are in the user's view.
- The debug window is a page served by the bridge, opened in a new browser tab. It shows every call that passed through
  MCP and its reply, the pictures included, and what an agent sees now: tools, state, log, the agent canvas.
- For tests, a picture is backed by a **label table**: every entity drawn, with its stable reference, its pixel
  position and whether it is visible. That table is text, so it can be a golden value. A headless software renderer
  (the one `src/runtime/thumbnail.ts` already has) answers the same view requests in vitest. An agent session
  captured in the debug window exports as a calls file (`tests/sessions/`), so a bug seen there becomes a regression
  test.
- Thirteen steps, V0 to V12. V0 (the relay) and V1 (the debug window) come first: with them the agent works in the
  open tab and the owner can watch it. V7 to V10 (added 2026-12-20) take four things from upstream's control channel:
  cancel and pending for long calls, UI input for tests, a port discovery file, and the switch from a headless
  session to the live tab. V11 (added 2026-12-23) shows the design to the user as a live 3D view in the chat, through
  MCP Apps. V12 (added 2026-12-27) lets an agent ask the user in the app for a pick or a value and go on with the
  answer, and tells it what the user selects and changes, through MCP Events.

## What exists

| Piece | Where | State |
|---|---|---|
| MCP tools as values, server over stdio and Streamable HTTP | `src/mcp/` (`nuocadTools`, `createServer`, `streamableHttpHandler`) | built (#41) |
| A tool answers `{structured, text}` only | `src/mcp/tool.ts:23` (`ToolResult`), `src/mcp/server.ts:66` | no image content |
| Tools reach the runtime only through the protocol | `src/mcp/context.ts` (`RuntimeEndpoint`) | built |
| Further runtime clients over a `MessagePort` | `src/runtime/serve.ts` (`connect`) | built; only tests use it |
| Another client's change pushed to the UI | `Pushed.revision`, `src/runtime/protocol.ts:257` | built: the tab redraws what an agent changed |
| `nuocad-bridge` on `127.0.0.1:8765` with pairing, Host and Origin checks, a streamed event reply | `src/bridge/server.ts`, `pairing.ts`; the app pairs in Preferences › Compute | compute role built; `/mcp` answers 501 |
| Orbit camera, JSON, animated | `src/ui/viewport/camera.ts` (`OrbitCamera`, `camera.animateTo`) | built; the session track records it |
| Standard views, Home, Fit | `src/ui/viewport/gestures.ts:36` (`STANDARD_VIEWS`), `camera.ts:309` (`fit`) | built, UI only |
| Canvas capture after a render | `src/ui/video.ts` (`addAfterEffect`, no `preserveDrawingBuffer`) | built for Export Video |
| Sketch glyphs, dimensions, points | HTML and SVG over the canvas (`src/ui/sketch/SketchOverlay.tsx`) | a canvas grab misses them |
| World point to screen pixel | `src/ui/viewport/view.ts:102` (`project`, `toScreen`) | built, live camera only |
| Stable entity references on screen | `BodyView.faces[i].ref` = `{step, index?, role?}` (`protocol.ts:47`) | built |
| Selection and hover | `useStore().selection`, `hover` (`store.ts:270`) | built |
| Software renderer in Node | `src/runtime/thumbnail.ts` (`renderMeshes`): orthographic, Home view, shaded faces and edges, PNG | built for demo thumbnails |
| Electron | none | not started |

## What upstream has

Read at `b01cd951` (the pin). NuoCAD takes upstream's names and reply fields where upstream has them (porting guide
§4, rules 4 and 5).

| Upstream | What it does | NuoCAD |
|---|---|---|
| `screenshot` tool (`crates/mcp/src/tools.rs:406`) | `view` or `camera` (radians; both is an error), `width`, `height` (default 960 × 600, clamped 16 to 4096), `source: "window" \| "model"`, `grid`, `axes`, `labels: "bodies"`, `path`. Answers an MCP image block and a JSON text block (`source`, `width`, `height`, `bytes`, `renderer`, `fallback`, `warning`) | ported in V2 and V3, with more label kinds and degrees |
| Body labels (`crates/engine/src/capture/body_labels.rs`) | callouts drawn on the pixels; the reply gains `labelled: [{label, body, pixel}]`, `unlabelled`, `hidden`; bodies under 12 visible pixels skipped; labels force a model render | the same fields, plus `ref` and `kind` for faces, edges and sketch entities |
| Bridged mode (`solidcraft-cli mcp --connect`, `docs/control-protocol.md`) | newline-delimited JSON over TCP to the running app. The agent's `view` and `camera` move the user's viewport: nothing renders offscreen | a relay through the bridge; the agent's view commands move its own canvas's camera, and the user's only when asked (decision 5) |
| `view.apply`, `view.save`, `view.list`, `view.fit`, `view.rename`, `view.delete`, `view.set_home`, `view.reset_home` (`crates/engine/src/cmd/browser.rs:119`) | named views and the camera; not undo steps | ported in V3 |
| `view.pick` (`crates/engine/src/cmd/view_pick.rs`) | `rays` (headless too) or `pixels` with `frame: "window" \| "model"`; hits with `body`, `face`, `edge`, `point`, `normal`, `depth` | ported in V3; the hits also carry `ref` |
| Selection (`crates/mcp/src/server.rs:697`) | every tool reply gets a text block "Selected in SolidCraft right now: N item(s)" (at most 64); `selection.get`; a `solidcraft://selection` resource; `select.set {items, add?}` sets it | `selection.get`, the resource and the reply line ported in V3; `select.set` built 2026-12-27 (`2026-12-27-selection-tools.md`) |
| `agent_cursor {show, speed, follow_camera}` (`crates/ui-egui/src/agent_cursor.rs`) | off by default; a second, labelled pointer glides to the command's toolbar button and to each pick before the command runs | V3, after `view.highlight` |
| Operations panel | names the running command, shows batch progress, a red X cancels it | the status chip (V0); cancel later |
| `compare_picture` (`tools.rs:441`) | the model's outline over a reference picture: `overlap` and the edges' gaps in mm at nine stations | V5 |
| `--step-log FILE` (`crates/mcp/src/step_log.rs`) | one JSON line per step with its delta or error | covered by the debug window's tap and Export |
| `control.pending`, `control.cancel {id?}`, `control.running`; the MCP tools `pending`, `cancel`, `running` (`docs/control-protocol.md` "Limits" and "Cancelling a request"; `docs/mcp.md`'s tool table) | a request not answered in 60 s (3600 s for `engine.batch`) answers `running: true` and keeps running; `pending` gives its reply when it lands; `cancel` answers `removed` (it never ran), `stopped` (nothing applied) or `cancellable: false` | V7 |
| `ui.click`, `ui.drag`, `ui.key`, `ui.text`, `ui.intent` (`docs/control-protocol.md` "UI"); the scenario harness (`crates/ui-egui/src/scenario.rs`, used by tests such as `sketch_typed_intent_tests.rs`) | real input events, one pointer event per frame; points on screen, in the world (`{"world": [x, y, z]}`) or on the open sketch (`{"sketch": [x, y]}`) | V8 |
| `control/current.port` (`docs/control-protocol.md` "Finding the port"; `docs/mcp.md` "The app listens when turned on") | the port the app took (27878, or the next free one), beside the token files, never the token; `solidcraft-cli mcp` with no arguments reads it; `--control PORT` takes exactly that port | V9 |
| Auto mode (`docs/mcp.md` "Choosing a mode", the modes table) | `solidcraft-cli mcp` bridges to the running app when it listens, else starts headless and moves to the app on a later call, as long as no design work has happened yet | V10 |

Upstream has no window or page that shows an agent's calls, replies and pictures; its in-app Assistant's tool cards
cover its own chat only. The debug window below is NuoCAD's own. Neither `ROADMAP.md` nor `docs/roadmap-detail.md`
plans more labels, shared pointing or MCP debugging.

## What earlier research decided

This plan builds on decisions taken before it; where it departs from one, the decisions at the end say so.

| Source | What it settled | Here |
|---|---|---|
| design.md, "Local MCP in browser and Electron" (decided 2026-10-15) | The open UI runs the CAD and the MCP handlers; the MCP front end knows routing, not CAD. Web: a local bridge on `127.0.0.1:8765` serves Streamable HTTP to the agent and relays to the tab over an outbound WebSocket, with pairing, Host and Origin checks, a client credential. Electron: the main process hosts the MCP listener and forwards to the renderer over narrow preload IPC; no bridge. One executor per document by lease; no tab, an explicit error; never a queued mutation. "MCP calls and render payloads stay local" | followed: the tools run in the tab, the endpoint forwards, the local bridge serves the web edition (decision 1). The WebSocket became a fetch stream down and POST up after the gate (decision 2); design.md is amended |
| design.md, "Next Steps": GATE-LOCAL-BRIDGE | Before building: prove a hosted HTTPS page pairs to a loopback WebSocket in current Chrome while Claude Code and Codex call a stub tool through it; on failure try an extension or a locally served companion page before changing the MCP contract | not run yet when written; passed 2026-12-19 (below). The compute bridge had proved `fetch` to loopback from the dev origins only (`docs/compute-bridge.md`, `allowedOrigins` then held only a placeholder hosted origin; since 2026-12-20 its default list holds `https://nuocad.com`, the live app). V0 starts with this gate |
| design.md, "Next Steps": LOCAL-BRIDGE, ELECTRON-MCP | request correlation, bounded payloads, pairing, single-tab routing, health and status, structured unavailable errors; the stdio packaging only after the browser protocol works | V0 is LOCAL-BRIDGE; V6 is ELECTRON-MCP |
| design.md, premise 6, and MCP-READBACK; the CAD landscape survey, "Verification" | renders alone cannot resolve dimensional error: ModelRift found renders "caught nothing that mattered" while numeric assertions caught far more. MCP readback returns renders *and* exact measurements | every picture comes with its label table and the measurements of what it shows; pictures are for pointing and spotting, numbers for checking |
| design.md, "Harness" | Pi, the embedded chat later, runs beside the browser or Electron renderer and ships without MCP | tools in the tab can serve an embedded chat with no relay at all |
| `2026-11-21-remote-runtime-findings.md` | a runtime on a server makes MCP a server endpoint; a WebSocket `Transport` with binary frames is planned for it | the NuoCAD-server relay, later (decision 1) |
| `2026-10-18-solidcraft-port-plan.md`, row 13 | headless render parity was rejected there because MCP-READBACK owns it | owned here, V4 |
| `docs/compute-bridge.md` | the bridge's pairing, checks and `/mcp` reserved on port 8765; in Electron, the main process holds the tokens and the renderer reaches it over preload IPC | reused |

## Architecture

### Where things run

```
 MCP client (Claude Code, Codex)                         Debug window (browser)
        │ Streamable HTTP, client credential                   │ GET /debug, /debug/events
        ▼                                                      ▼
 ┌──── the MCP endpoint: nuocad-bridge on 127.0.0.1 (web), Electron main (desktop) ─────┐
 │      (the NuoCAD server can host the same forwarder later)                           │
 │  createServer from nuocad/mcp/server: initialize, sessions, the client credential    │
 │  forwards tools/list, tools/call, resources/* to the executor tab                    │
 │  tap: every request and reply, kept in a ring buffer, streamed to /debug             │
 └──────────────────────────────┬───────────────────────────────────────────────────────┘
       web: a fetch stream down and POST up (decision 2); Electron: IPC
                                ▼
 ┌────────────────────────── the open tab or Electron renderer ────────────────────────┐
 │  agent link (src/ui/agent/): listTools / callTool of nuocad/mcp (no SDK, no DOM)     │
 │    ToolContext ── runtime endpoint ──► the worker, over its own connect port         │
 │               └── view endpoint ─────► the UI thread: the agent canvas (offscreen,   │
 │                                        a camera per session), the user's camera,     │
 │                                        canvas, selection, overlays                   │
 │  status chip: "Agent connected · <intent of the last call>"                          │
 └──────────────────────────────────────────────────────────────────────────────────────┘
```

- **The tools run in the tab**, as design.md decided: `nuocadTools` and the new view tools, called with `listTools`
  and `callTool` (`src/mcp/tool.ts`). That layer has no MCP SDK, no DOM and no transport (the MCP library plan's
  principle 2), so it loads in the browser as it is. An embedded chat later calls the same tools with no endpoint in
  between. The file tool answers with the app's own Save and Open there, not `nodeFileHandlers`.
- **The endpoint only forwards.** It runs the SDK server (Node), answers `initialize`, holds sessions and checks the
  client credential, and forwards each `tools/*` and `resources/*` request to the executor tab with a correlation id.
  It knows no CAD, so the same forwarder serves the local bridge, Electron's main process and the NuoCAD server.
- **The tab's agent link** gives the agent its own runtime session: it posts `connect` with a fresh `MessagePort` to
  the worker (`serve.ts`), so the agent's mutations reach the user's view as a pushed revision, exactly as a second
  client's do in the tests today. View requests (below) are answered on the UI thread.
- **Electron** (V6): a local MCP server in the main process, the link over preload IPC, no bridge. Nothing in V0 to
  V5 assumes the browser beyond the link's transport.

### The relay's transport

For the web edition only. The tab cannot listen, so the endpoint sends requests down a connection the tab holds open.
design.md first decided an outbound WebSocket; after GATE-LOCAL-BRIDGE passed with both, the link is a stream down and
POST up (decision 2): `GET /v1/tab/requests` (a `text/event-stream` read with `fetch`, the bearer token in
`Authorization`, as the compute job events are read today, `src/compute/net.ts:131`) and `POST /v1/tab/answers`.

What a page can use to reach the bridge on loopback. A page cannot open a plain socket, so upstream's transport (one
JSON message per line over TCP, from its native app) is not open to the tab:

| Transport | From an ordinary hosted page | Cost |
|---|---|---|
| Plain TCP or Unix socket | no: Chrome's Direct Sockets API is for installed Isolated Web Apps only | — |
| A stream down, POST up (`fetch`) | yes | nothing new: the compute jobs read their events this way, the bridge keeps to Node's own modules, the token travels in `Authorization`; one request more per answer, under a millisecond on loopback |
| WebSocket | yes | Node opens WebSocket connections but cannot accept them: the bridge needs the `ws` package or its own framing (handshake, masking, fragments, ping, close). The browser's `WebSocket` sets no `Authorization` header, so the token goes in the first message or the URL |
| WebTransport (HTTP/3) | only with a certificate whose hash the page knows, valid for at most 14 days | too much setup for loopback |
| WebRTC data channel | yes, after a signalling step | out of proportion |

Both workable transports carry pictures as bytes: requests down are small JSON; answers up, the PNGs included, travel
as a POST body or as binary WebSocket messages. Both notice at once when the tab goes. What neither has shown yet is
what the gate is for: whether Chrome lets a page served from an `https://` site reach `http://127.0.0.1` through its
mixed-content rules and its Local Network Access prompt, and whether it treats `fetch` and WebSocket alike there
(Safari and Firefox may answer differently). The compute bridge was reached from the local dev origins only.

**GATE-LOCAL-BRIDGE passed on 2026-12-19 with both transports** (`scripts/gates/local-bridge/README.md`). A page on
a public HTTPS origin, in the owner's Chrome 159, paired with the stand-in bridge on loopback and held the link over
the fetch stream and over a WebSocket; Claude Code 2.1.352 and Codex 0.177.4 called stub tools through it and read a
picture the tab drew (up to 3.6 MB). Mixed content did not block `http://127.0.0.1` or `ws://127.0.0.1`; the only
browser gate is Chrome's Local Network Access prompt, which held the first request until the owner allowed it and
then covered both transports. The WebSocket framing on Node's own modules came to about 140 lines
(`scripts/gates/local-bridge/websocket.ts`). Without the permission, fetch fails as a CORS error and the WebSocket
with close 1006: the page cannot tell a denied permission from a bridge that is not running, so the app explains the
prompt before it triggers it and names both causes when the link fails.

Plain sockets fit where no page is involved: Electron's main process is Node and can listen on TCP, a Unix socket or
stdio, and reaches the window over IPC; an MCP client that speaks only stdio can reach the bridge through a small
`nuocad-mcp --connect` that relays over a Unix socket, as upstream's does over TCP (Claude Code and Codex speak HTTP
to the bridge directly, so this is optional).

- **One executor tab.** The first tab to open the stream after pairing holds the link; another tab asks the user to
  take over (design.md's lease, here kept in the bridge's memory, since there is no sync server yet).
- **No tab, no call, but always the tool list.** With no tab linked, every call answers `Unavailable` ("no NuoCAD tab
  is linked to this bridge: open the app and turn on Agent access"), and a mutation is never queued for a tab that
  comes back. `tools/list` still answers NuoCAD's real tools: the list the last tab sent, kept in the bridge's state
  directory, or the package's own list before any tab linked. The gate showed why: an error from `tools/list` makes
  Claude Code drop the server's tools for the session and Codex fail its startup, and Codex does not follow
  `tools/list_changed`, so a list that is right only once a tab links never reaches a Codex session started before.
- **Sessions are capped.** Claude Code never ends its MCP session (no `DELETE /mcp`), so the relay keeps at most 64 and
  drops the idle ones first, as `streamableHttpHandler` does.
- **Timeouts.** A request unanswered in 60 s answers `Unavailable` with `sideEffects: "unknown"` for a mutation, so
  the agent calls `get_operation` before resending (the porting guide's outcome (d)).

### The view protocol

Requests the tab's UI answers. Ids follow upstream where upstream has the command.

| Request | Answers | Changes what the user sees |
|---|---|---|
| `view.state` | both cameras (`OrbitCamera`): the agent canvas's and the user's; canvas sizes, named views, the selection and hover as stable references, the open sketch, the open dialog and its picks, hidden bodies | no |
| `view.render` | a PNG and its label table (below). `source: "model"` (the default) renders the agent canvas: offscreen, from its camera, or from a `view` or `camera` given, which the agent camera then keeps. `source: "viewport"` is what the user sees, overlays included | no |
| `view.apply` | moves a camera to a `view` or `camera`. `target: "agent"` (the default) moves the agent canvas's; `target: "user"` moves the user's, animated, to show the user the work | only with `target: "user"` |
| `view.save`, `view.list`, `view.fit`, `view.home` | upstream's named views and fits; `fit` and `home` take `target` as `view.apply` does, `fit` also `refs` (frame these entities) | only with `target: "user"` |
| `view.pick` | the first hit per pixel or ray, plus bodies, faces, edges and corners with `through: true` | no |
| `select.*` | set the selection by item or rule, or change what a click picks or shows | yes |
| `view.highlight` | lights entities in the agent colour with an optional short note beside them, until cleared, replaced, or the user clicks | yes, without touching the selection |

**The user's selection** is ported as upstream has it: `selection.get` (a read), a `nuocad://selection` resource, and a
line on every tool reply while something is selected ("Selected in NuoCAD right now: 2 edges: E3 `{step: s4, role:
side:l1}`, …", at most 64 items), so the agent knows what "this edge" means without asking.

*(Changed 2026-12-27: `2026-12-27-selection-tools.md` builds `select.set` and the other select commands, which do write
the selection.)* Upstream's `select.set` (the agent setting the user's selection, so a dialog opens with the agent's picks)
was left out of this plan: it changes the user's state and needs its own rules for a selection the user is building.
`view.highlight` points without touching it. While a pick dialog is open, the selection it took is held for Cancel to
restore (`openDialog(d, takeSelection)` and `cancelDialog`, ported from upstream in #52). `selection.get` lists what
stays selected followed by the dialog's picks. `select.set` and the rules fill the active input.

**The label table.** Upstream's three lists, widened from bodies to every kind of entity. `labelled` has one row per
label drawn: `{label, kind, body, ref, pixel: [x, y]}`, where `label` is the short tag in the picture (`B1`, `F3`,
`E12`, `p4`), `kind` is body, face, edge or a sketch entity's kind, and `ref` is the stable reference a command takes
(`{step, role}` for a face or edge, a sketch entity's id). `unlabelled` lists what was drawn but got no room for a
label, and `hidden` what the view does not show (behind another body, or under 12 visible pixels, upstream's
threshold). The agent reads the picture, names `E12`, and the table turns `E12` into its `ref`. `labels` takes
`"bodies"` (upstream's only kind), `"faces"`, `"edges"`, `"sketch"` or `"none"`, capped at 60 labels per picture,
largest visible area first.

**Overlays in a viewport picture.** Sketch glyphs and dimensions are HTML and SVG over the WebGL canvas, so a canvas
grab misses them. `view.render` composes the picture on a 2D canvas: the WebGL frame (grabbed in `addAfterEffect`,
as `video.ts` does), then the overlay's SVG serialized and drawn as an image, then the labels. Whether every overlay
element survives serialization is checked in V2's first commit; what does not is drawn from the sketch geometry
directly.

**The agent canvas.** The agent looks through a canvas of its own, so it can take any view without moving the
user's (owner, 2026-12-19). It is the tab's three.js scene rendered a second time, into a render target, with a camera
per MCP session (and one for the debug window), kept in the tab while the session lives and starting as a copy of
the user's camera. The shaded material's `viewDir`, the fat lines' `resolution` and the `view` module's globals follow
the user's camera today (`scene.tsx:28`, `lines.ts:10`, `view.ts`), so the agent pass sets them and restores them in
the same frame. It draws the selection, hover and agent highlights as the user's view does; sketch glyphs and
dimensions, which are HTML over the user's canvas, are drawn from the sketch geometry. It renders only on request,
not every frame.

**Showing the user the work.** The agent may still move the user's view (`target: "user"`), so the user can see what
it builds; construction can move out of the frame, a new body beside the old one or a feature on the back face. To
know when, every mutation's reply carries `userView: {visible, outside, hidden}`: how many of the entities the change
created or changed lie in the user's frame, outside it, or behind other bodies. With some `outside`, the agent calls
`view.fit {target: "user", refs}`. The user's camera moves animated, never during a gesture the user is making (the
move is then dropped and answered `Busy`), and the chip names why it moved.

### The MCP surface

- **`screenshot`** (upstream's name, a tool of its own, so an agent asked for a picture finds it): upstream's `view`,
  `camera` (degrees here), `source` (`model`, the agent canvas, by default; `viewport` for what the user sees),
  `labels`, `grid`, `axes`, `width`, `height` (upstream's default 960 × 600, at most
  2048 on the long side, since a larger picture costs the agent tokens without showing more). `path` is left out: the
  picture travels in the reply. It answers MCP image content (`{type: "image", mimeType: "image/png", data}`), upstream's
  reply fields and the label table as `structuredContent`, and a text block: the camera, the size, the label table as
  a compact table.
- **`view`**: one tool for the view commands, `{id, params}`, as `read` and `execute` take theirs (stage 4's one tool
  per effect class). Its effect class is new: `view`, neither read-only (it may move the user's camera) nor
  destructive. `list_commands` lists the view commands with `effects: "view"`; `describe_command` answers their
  schemas.
- **`ToolResult` gains `images`**: `readonly images?: readonly {mimeType, data: Uint8Array}[]`, which `createServer`
  turns into image content before the text block. A host tool can return pictures the same way.
- **Server instructions** gain three lines: look before you claim (take a `screenshot` after a change you describe to
  the user); point instead of describing (`view.highlight` the entity you talk about); look through your own canvas,
  and move the user's view only to show the user your work (when a reply's `userView` has entities `outside`).
- **Without a tab** (`nuocad-mcp` over a headless runtime), the view tools answer from the software renderer from V4
  on; until then they are not listed.

### What the user sees in the app

- An **Agent access** switch (Preferences, and a status-bar chip). Off by default; on, the tab pairs with the bridge
  (the existing pairing) and opens the stream.
- The chip shows the link state and, while a call runs, its `intent` ("Agent: fillet the top edges, 2 mm").
- Agent highlights in their own colour, with the note, cleared by Esc or a click.
- The agent's own looking never moves the user's view. When the agent moves it to show its work (`target: "user"`),
  the move animates as the user's own do, waits out a gesture in progress, and the chip says why ("Agent: showing the
  new boss"). A preference, Agent may move my view (on by default), turns it off; those calls then answer `Disabled`.
- A mutation the agent lands shows in the timeline as any step does. Undo is the user's as always.

### The debug window

A page the bridge serves on its own origin, `http://127.0.0.1:8765/debug`, opened in a new browser tab from the app
(Agent › Open MCP debug window, `window.open` with no window features) or from the link the bridge prints at start. It works while the tab reloads or is
closed, and it shows what MCP clients got, not what the tab meant to send: the bridge is the one place every call
passes.

Access: the bridge prints the debug link with a one-time code in its fragment; the page trades it for a debug token,
as the app's pairing does (`pairing.ts`). The debug token reads the tap and calls read-only and view tools only.

Panes:

1. **Calls**: every tool call of every session, newest first, with the client's name, the tool, the arguments, the
   reply's text block, its `structuredContent` (folded JSON), its pictures inline, the revision before and after,
   the time taken, and refusals marked. Filters by session, tool and command id.
2. **What an agent sees now**: the server instructions; the tool list with each tool's schema and its size in bytes;
   `get_state`; the log (`get_history`); the commands (`list_commands`). Refreshed when a revision is pushed.
3. **Agent canvas**: each session's agent camera and its latest picture, with the label table beside it; hovering a
   row rings its label in the picture. A **Look** button renders from the debug window's own camera on the agent
   canvas (Home, the standard views, a typed camera, or a session's camera copied), so the owner can see what the
   agent would see without asking it and without moving its camera.
4. **Export**: the calls of a session as a calls file for `tests/sessions/` (below), or as a JSON transcript with the
   pictures, for a bug report.

The tap keeps the last 500 calls in memory and nothing on disk. Pictures in it count against a 64 MB cap; the oldest
go first.

## Views for debugging and tests

The same views serve three readers besides the agent: the owner in the debug window, a developer's agent checking its
own change in the running app, and the test suite.

**Label tables as test oracles.** A picture cannot be a golden value: GPU, driver and antialiasing differ between
machines. Its label table can: which entities a view shows, where (rounded to whole pixels), and which are hidden.
"From the top, the four hole edges are visible and the bottom face is not" is a stable assertion that catches a wrong
face role, a missing hole, a flipped normal or a camera that frames the wrong thing.

**A headless renderer for vitest** (V4). `thumbnail.ts` already rasterizes the runtime's display meshes in Node,
without a browser. It grows the offscreen half of `view.render`: any `OrbitCamera` (perspective too), labels and the
label table, sketches drawn as lines. Then `view.render`, `view.pick` and `screenshot` answer headless as well, and
vitest runs them. Its pictures are deterministic on one machine, so a perceptual comparison (a small per-pixel
tolerance) is usable for a few hand-picked cases; label tables carry the rest.

**Recorded sessions take view reads.** A calls file already holds reads with `expect` (`tests/sessions/README.md`).
`{"read": "view.render", "params": {"view": "top", "labels": "edges"}, "expect": {"labels": [...]}}` is then a check
like any other; the session test replays it headless.

**From the debug window to a regression test.** Export (pane 4) writes a session's mutations as a calls file, its
reads and renders as reads with `expect` taken from the replies the agent got. A misbehaviour seen in the debug window
becomes `bun scripts/project.ts record tests/sessions/<name>.calls.json` and stays a test, as the sessions README asks
for bugs shown by a sequence of steps.

**A developer's agent checks its change in the real app.** A coding agent working on NuoCAD can connect to the
running dev app's bridge and use `execute`, `screenshot` and `view.state` to check that a change shows as meant,
with the entities labelled. Clicking through the UI with browser tools stays the check of the UI itself (dialogs,
clicks), but whether the model came out right is then one call with a labelled picture and a table.

**Parity between the two renderers.** A test in the browser lane (V5) renders the same design from the same camera in
the tab and headless and compares the label tables: same entities, same visibility, positions within 2 px. That keeps
the headless renderer an honest stand-in for the app.

**A debug read of the UI.** `view.state` with `detail: "debug"` adds what a bug report wants and an agent rarely
needs: the active tool, the open dialog's inputs, the store's flags (sketch mode, replay, preview). Available to the
debug token always, to an agent only when the app runs in development mode.

## From upstream's control channel (added 2026-12-20)

The owner compared upstream's `--control PORT` channel with this plan's relay (the side chat of 2026-12-20, at the pin
`b01cd951`) and took four of its features. Upstream's channel is an automation API of its own under MCP; NuoCAD keeps
MCP the whole way down, so each feature arrives here as MCP tools or relay behaviour, answered by
`src/mcp/dispatch.ts` in the tab as everything else is, never as a second protocol.

**V7: long calls, `pending` and `cancel`.** Builds on `docs/control-protocol.md` "Limits" (the 60 s and 3600 s waits,
`running: true`, `control.pending`) and "Cancelling a request" (`control.cancel {id?}` and its outcomes), and on
`docs/mcp.md`'s `pending`, `cancel` and `running` tools. Today the relay gives up at a flat 60 s and answers
`Unavailable` with `sideEffects: "unknown"`; the agent cannot learn what the call did except by reading the state.
Planned:
- The relay waits 60 s, or 3600 s for `batch`, as upstream does. Past that the call answers a refusal `Running`
  (`isError`, `sideEffects: "unknown"` until it lands) that names the request, and the relay keeps waiting for the
  tab's answer instead of dropping it.
- `pending` (read-only) is answered by the relay itself: `{pending: <id>, tool, done: false, running_s}` while the
  call runs, `{done: true, reply}` once (the reply the agent would have got), `{pending: null}` with nothing
  outstanding. It belongs to the MCP session, as upstream's belongs to the connection.
- `cancel` is forwarded to the tab with the request id the tab already holds (`/v1/tab/requests` carries it). The tab
  answers one of upstream's three outcomes: `removed` (the call waited its turn and never ran), `stopped` (the runtime
  dropped the computation and applied nothing; needs the worker to take a cancel, which it cannot today), or
  `cancellable: false` (it will finish; `pending` gets its result). MCP's own `notifications/cancelled` from a client
  takes the same path.
- While a session's call is pending, that session's further mutations are refused `Busy` and not run, so nothing
  lands unseen behind it (upstream's `busy: true`); reads still answer.
- `running` lists every outstanding call of every session, without parameters, as `control.running` does; the debug
  window's Calls pane marks them.
- A tab that goes away mid-call still answers `Unavailable` with side effects unknown, and `get_operation` with the
  operationId stays the check before a resend.
- `Running` and `Busy` join the refusal codes (`ErrorCode` in `src/ops/errors.ts`; `Busy` is also V3's answer to a
  view move during a user gesture).

**V8: UI input for tests and debugging.** Builds on `docs/control-protocol.md` "UI" (`ui.click`, `ui.drag`, `ui.key`,
`ui.text`, `ui.intent`) and upstream's scenario harness (`crates/ui-egui/src/scenario.rs`, which steps the same
vocabulary in its own tests, `sketch_typed_intent_tests.rs` among them). The tab dispatches DOM `PointerEvent`,
`KeyboardEvent` and `InputEvent` at the element under the point, one pointer event per animation frame, so the app
sees them as a person's input. Points are CSS pixels of the window, a world point (`{world: [x, y, z]}`, projected with
the user's camera) or a point on the open sketch (`{sketch: [x, y]}`), as upstream's harness takes them; `ui.intent`
maps to the app's own actions (`src/ui/actions.ts`, `src/ui/keys.ts`) rather than a pixel. Recorded sessions
(`tests/sessions/`) gain input steps, so an interaction bug (a click that picks the wrong face, a typed value lost on
a stage change) replays as a test, not only a command sequence: dialogs and keys replay under happy-dom, viewport
picks in the browser lane (V5). The debug window's Export writes input steps beside the calls. Who may send input is decided
(below).

**V9: a port discovery file.** Builds on `docs/control-protocol.md` "Finding the port" and `docs/mcp.md` "The app
listens when turned on". Today the bridge takes the config's port (8765) or fails when it is taken. Planned: without
`--port`, the bridge takes the config's port or the next free one of a short range, and writes the port it took to
`bridge-current.port` beside the state file (the same folder and permissions as `bridge-tokens.json`), never a token;
it removes the file at exit when the file still names it. `--port N` takes exactly N with no fallback, as
`--control PORT` does. The file serves local programs: `nuocad-bridge --mcp-setup`, and the stdio front of V10, which
spares an MCP client a URL and a credential in its config. A page cannot read the file, so the tab, when its bridge
address does not answer, probes the same short range for `/v1/health` naming `nuocad-bridge` (one Local Network
Access permission covers them) and offers the address it found.

**V10: from a headless session to the live tab.** Builds on `docs/mcp.md` "Choosing a mode" (the modes table: auto
bridges to the running app, else starts headless and moves to the app on the next call while no design work has
happened). Planned: `nuocad-mcp` with no design file runs in auto mode. It reads V9's port file and, when a bridge
answers with a linked tab, relays to it (stdio in, the bridge's `/mcp` out, the client credential read from the state
folder); otherwise it serves a headless runtime of its own, and before each later call looks again and moves to the
tab, but only while that headless session has done no design work (no mutation landed and no file opened). After design
work it stays headless for the rest of the session and its replies say so, since moving would leave that work behind,
upstream's rule. The move sends `tools/list_changed` (Claude Code follows it; Codex does not, and needs none, the tool
names being the same). `nuocad-mcp --headless` never moves, and a design file on the command line means headless. The
bridge runs a headless runtime of its own too (owner, 2026-12-20, decision 7): an agent that talks to the bridge
directly before a tab links gets a headless session instead of `Unavailable`, and moves to the tab when one links,
under the same rule (only while that session has done no design work). The bridge then carries the CAD runtime
(OCCT's wasm in Node, as `nuocad-mcp` does), loaded on the first such session, not at start.

**Who may send UI input (V8)** *(Decided 2026-12-20, owner: the recommended option)*. The `ui.*` input tools are off
unless the app runs in development mode or Preferences › Compute › Agent access › "Let the agent use the mouse and
keyboard" is on, and the debug token never sends input. Input from an agent moves the user's pointer focus and can
type into whatever has focus, so it is opt-in. Not taken: any agent always, and input in tests only.

## Steps

| Step | Builds | Needs | Estimate (human / CC) |
|---|---|---|---|
| V0 Relay | GATE-LOCAL-BRIDGE first (a hosted HTTPS page, both transports, Claude Code and Codex calling a stub tool); then design.md's LOCAL-BRIDGE: `/mcp` on the bridge forwarding to the tab; the tab's agent link running `nuocadTools` (`connect` port to the worker); Agent access switch and status chip; one executor tab; `Unavailable` without a tab | — | ~1.5 weeks / ~1.5 days |
| V1 Debug window | the tap; `/debug` page and its token; panes 1 and 2; Export as a JSON transcript | V0 | ~4 days / ~0.5 day |
| V2 Pictures | the view endpoint; the agent canvas (offscreen, a camera per session); `view.state`, `view.render` (both sources, the viewport's overlays composed); `screenshot` with image content; `ToolResult.images`; pane 3 | V0 | ~1.5 weeks / ~1.5 days |
| V3 Pointing | `view.apply`, `view.save`, `view.list`, `view.fit`, `view.home` with `target`; the `userView` counts on mutation replies; `view.pick`, `view.highlight`; `selection.get`, its resource and the reply line; labels for faces, edges and sketches; then upstream's `agent_cursor` | V2 | ~1.5 weeks / ~1.5 days |
| V4 Headless views | `thumbnail.ts` grown into the offscreen renderer; view tools in `nuocad-mcp`; view reads in calls files; Export as a calls file | V3 | ~1 week / ~1 day |
| V5 Sketch-plane picture and checks | `TODOS.md`'s picture of one sketch plane (orthographic, mm per pixel, layers, a region in mm); upstream's `compare_picture`; the renderer parity test | V4 | ~1.5 weeks / ~1.5 days |
| V6 Electron | design.md's ELECTRON-MCP: a local MCP server in the main process (the same forwarder, `/mcp` and `/debug` on loopback), the link over preload IPC | an Electron edition | **built 2026-12-20** as the electron-edition plan's EL6 (`src/electron/agentServer.ts`, `src/ui/agent/windowLink.ts`; the relay's `link`, and an upper bound on every request) |
| V7 Long calls | the 60 s and 3600 s waits, the `Running` refusal, `pending`, `cancel` (forwarded with the request id; `removed`, `stopped`, `cancellable: false`), `running`, `Busy` for a session with a call outstanding; MCP's `notifications/cancelled` | V0 | ~4 days / ~0.5 day |
| V8 UI input | `ui.click`, `ui.drag`, `ui.key`, `ui.text`, `ui.intent` in the tab, one pointer event per frame; world and sketch points; input steps in calls files and in Export; the input switch | V1 (V3 for world and sketch points) | ~1.5 weeks / ~1.5 days |
| V9 Port discovery | the port fallback, `bridge-current.port`, `--port` exact; `--mcp-setup` reading it; the tab's probe of the range | V0 | ~2 days / ~0.5 day |
| V10 Headless to tab | `nuocad-mcp` auto mode: the stdio relay to the bridge, the headless fallback, the move while no design work happened, `--headless` | V9 | ~4 days / ~0.5 day |
| V11 Live 3D view in the chat | MCP Apps: `_meta` through every MCP layer; `show_design` and the app-only `design_scene`; the viewer as one HTML file with three.js inside; `view.highlight` drawn there (headless too); the user's picks sent to the model | V4, V10 | ~1.5 weeks / ~1 day; **built 2026-12-23** |
| V12 Asking the user, and events | the `user` tool (`user.ask`, `user.answer`, `user.withdraw`, `user.events`) and its card in the app; the feed of what the user did, as the resource `nuocad://user/events`; the MCP Events extension in `nuocad-mcp`, whose front moves to the MCP SDK v2 | V3, V10 | ~1.5 weeks / ~1 day; **built 2026-12-27** |

**V6 and the control channel.** Electron's main process could listen on a plain socket as upstream's `--control`
does, since it is native code. It still serves MCP (Streamable HTTP on loopback) and links to the renderer over IPC
with MCP's requests, not a control API of its own: the tab and Electron keep one tool implementation
(`src/mcp/dispatch.ts`), and the debug window and V7 to V10 work in both without a second protocol.

**V0 built 2026-12-19:** the relay in `nuocad-bridge` (`src/bridge/relay.ts`, the client credential and
`--mcp-setup` in `mcpToken.ts`), the tab's link and Agent access (`src/ui/agent/`, Preferences › Compute, the app
bar's chip), MCP requests answered from values without the SDK in one place for the tab and `nuocad/mcp/server`
(`src/mcp/dispatch.ts`), tested end to end in `tests/bridge-mcp.test.ts` and checked by hand: Claude Code built a box
in the dev app's tab and Codex read it back, and the tab relinked after the bridge restarted. Beyond the plan: the
tab tells the bridge when the design or the command list changed (`POST /v1/tab/events`), so resource subscriptions
work through the relay.

**V1 built 2026-12-20:** the tap (`src/bridge/tap.ts`), the `/debug` routes and their access (`src/bridge/debug.ts`:
one-time codes in the link's fragment traded for a read-only debug token; a printed link, and Preferences › Compute ›
Agent access › Open MCP Debug Window, which asks `POST /v1/debug/link`), the page (`src/bridge/debugPage.ts`) with
panes 1 and 2 and Export as a JSON transcript; tested in `tests/bridge-debug.test.ts` and, the page under happy-dom,
`tests/bridge-debug-page.test.ts`, and checked by hand: Claude Code built a plate in the dev app's tab while the
window listed each call with its command, intent and revisions. Choices of the build: the tab reports the revision
before and after each tool call beside its answer (the agent does not get it); the window's own reads are not
tapped; the page's script is a type-checked function served as its own source, under a policy with no inline script.

**V2 built 2026-12-20:** `screenshot` and `view` (`view.state`, `view.render`) in `src/mcp/view.ts`, listed by the
bridge before a tab links (they answer Unavailable then); `ToolResult.images`, written as MCP image blocks before the
text; the MCP session id carried from the relay to the tab, so each session keeps a camera of its own
(`src/ui/agent/view.ts`, at first where the user's is, at most 32 kept); the agent canvas (`src/ui/viewport/
agentCanvas.ts`) with body labels from an id pass (a body under 12 visible pixels is "covered"); the viewport source
with the SVG overlays and the compass composed; pane 3 of the debug window (each session's latest picture and its
camera, and Look, from a camera of the window's own through `POST /debug/look`, not tapped). Tested in
`tests/mcp-view.test.ts`, `tests/agent-view.test.ts` and the page test, and checked by hand in Chrome: iso with
labels, top, a perspective camera, the viewport with an open sketch, and Look, the user's camera unmoved throughout.
Choices of the build, departing from the text above: the agent's frame is drawn into the viewport's own canvas, its
drawing buffer resized to the picture, copied onto a 2D canvas, and the user's size and frame put back in the same
task, instead of a render target, because three.js leaves its output colour conversion out of render targets, which
the line materials apply and the body shader does not, so a render target would shift the line colours; a viewport
picture draws the user's frame again and copies it at once instead of hooking `addAfterEffect`. Known limits, for V3
and V4: the grid and the wireframe silhouettes are built for the user's camera, and the grid and the origin show as
the user's switches show them; the size of the origin's and the construction planes' squares follows the user's zoom;
sketch glyphs (dimensions, constraints) are HTML and so only in viewport pictures, which say so in a warning on model pictures while a sketch is open; HTML
overlays (value boxes, dialogs, chips) are not in viewport pictures. Not built yet in pane 3 (recorded at the ship of
V0–V4, in `TODOS.md`): the label table beside the picture, the ring on a label while its row is hovered, and Look from
a typed camera or a session's camera copied.

**V3 built 2026-12-20:** in `src/mcp/view.ts`, the tab's side in `src/ui/agent/` (`view.ts`, `selection.ts`,
`userView.ts`, `marks.ts`; its `refs.ts`, `pick.ts` and `labels.ts` moved to `src/view/` in V4) and
`src/ui/viewport/AgentMarks.tsx`:
- **The selection:** `selection.get` (a `view` command, and `read` takes it), the `nuocad://selection` resource with
  its change events through the bridge, and the block every reply carries while something is selected.
- **Moving a camera:** `view.apply`, `view.fit` (refs or the whole design) and `view.home`, with `target` and `why`.
  The user's view moves animated and the chip says why; a move is refused `Busy` during the user's gesture and
  `Disabled` when Preferences › Compute turns it off.
- **`view.pick`:** pixels of the session's last picture or of the user's viewport, or world rays.
- **`view.highlight`:** marks in the agent's purple and a note, until the agent replaces or clears them, or the user
  clicks or presses Esc.
- **Labels:** `labels` `"faces"`, `"edges"` and `"sketch"`, at most 60 a picture, with the table of refs.
- **`userView` on every change's reply,** with a note while something is out of sight.

Checked by hand in Chrome:
- Face and edge labels from iso (an edge behind the pin not counted) and sketch labels from top.
- Picks at each face label's pixel naming the same faces, in the viewport and along rays.
- The highlight and its note in the user's tab, cleared by a click.
- A body built 300 mm off counted outside and brought into view by `view.fit {target: "user"}`; a body inside the
  plate counted hidden.
- A face clicked by the user reaching `get_state`'s reply and `selection.get`.

Choices of the build, departing from the text above:
- **Display meshes:** `view.pick` meets the display meshes (edges within 4 px, corners within 8 px, or the pick slack
  for rays); upstream meets the exact geometry.
- **Indices:** labels, picks and the selection number faces and edges as the display mesh does, which `get_state`'s
  topology need not share (an edge was 2 in one and 0 in the other). The texts therefore give the ref, and the index
  only where there is none.
- **`userView` counts bodies,** those the change created or rebuilt (a new mesh), not faces or edges. It is measured
  against the frame the user's camera is heading to.
- **Sketch labels** are projected with no test of what covers them.
- **Marks are depth-tested,** so a highlight does not show through other bodies.
- **Named views:** `view.save`, `view.list` and the other named-view commands are design data and undo steps upstream
  (`crates/engine/src/cmd/browser.rs`), so they wait for a port of their own with the Named Views folder.
  *(2027-01-01: `view.save`, `view.list`, `view.delete` and `view.frame` are built as registry commands, and `view.apply` takes `saved`:
  [2027-01-01-agent-command-interfaces.md](2027-01-01-agent-command-interfaces.md). The folder is left.)*
- **`agent_cursor`** (~930 lines upstream) waits for its own round too.
- **No `view` effect class in the registry:** the view commands are not registry commands (they change no design), so
  `list_commands` and `describe_command` do not list them; the `view` tool's description names each with its params,
  and its `id` enum is the list. (Recorded 2026-12-20 at the ship of V0–V4.)

**V4 built 2026-12-20:** the view core in `src/view/` (no DOM, no three.js, nothing of the app), which the tab's
endpoint answers through too:
- **The software renderer** (`render.ts`, `font.ts`): any orbit camera, parallel or perspective; shaded faces, dark
  edges and sketch lines depth-tested against them; the grid and the origin when asked; an id pass whose per-entity
  pixels go through the same anchor step as the tab's, so labels land alike; labels on a dark pill in a 5 × 7 font
  drawn twice its size. About 150 ms a 960 × 600 picture.
- **The headless endpoint** (`headless.ts`) gives each session a camera from Home fitted to the design. Requests
  that need a user (the viewport source, `target: "user"`, a pick in the user's view) return `Unavailable`.
  Since 2026-12-27, the design's agents share one selection (`select.*`, `selection.get`).
  `nuocad-mcp` serves `screenshot` and `view` through it (`--tools` names them too), with view instructions of its
  own (`HEADLESS_VIEW_INSTRUCTIONS`); `nuocad/mcp/server` exports it.
- **View reads in calls files:** `view.render`, `view.pick`, `view.apply`, `view.fit`, `view.home` and `view.state`
  between the calls, answered as the `view` tool answers an agent from the recording's own camera, with `expect` and
  `refused` as any read; `expect` names steps by `$<n>` as params do. `tests/sessions/agent-views` holds them.
- **Export as a calls file** (`src/bridge/callsExport.ts`, `GET /debug/calls-file`, a second Export button): the
  changes as calls, the reads and pictures as reads with `expect` from the replies, step ids as `$<n>` references.

Checked: the face labels of the V3 live check's design (F1 to F5) and its 11 edges come out as the tab drew them;
picks at each label's pixel name its face; an exported agent session records again; the built `nuocad-mcp` answers a
labelled screenshot (`scripts/package-check.sh`).

Choices of the build, departing from the text above:
- **A new renderer beside `thumbnail.ts`,** not grown from it: the thumbnails are written into project files, and
  moving their renderer would change those bytes.
- **The calls file's field is `labelled`,** the reply's own, not `labels` as the example above has it; an `expect`
  gives roles, not step ids (unless as `$<n>`), and no pixels unless the position is the point.
- **The headless grid is laid out for the picture's camera,** the tab's for the user's (its known limit above).
- **No silhouettes:** curved faces show the display mesh's edges only, where the tab draws silhouette lines too.
- **Labels may differ where they crowd:** the font's pills are not the tab's, so a label that collides in one may not
  in the other; the parity test (V5) measures it.
- **Out of `src/ui/`:** the orbit camera's maths moved to `src/view/orbit.ts` (`ui/viewport/camera.ts` keeps the
  user's camera controller and re-exports them), the sketch geometry to `src/sketch/geom.ts`, the refs, picks and
  labels to `src/view/refs.ts`, `pick.ts` and `labels.ts`, and the per-session cameras to `src/view/cameras.ts`; the picture's
  colours are copied into `src/view/palette.ts`, held equal to the theme by a test. So `nuocad-mcp` and
  `nuocad/mcp/server` load nothing of the app; `nuocad/mcp` stays the tools layer alone, without the endpoint.
- **Export leaves out** what reads the app rather than the design (`get_state`, `get_history`, the command list, the
  selection, the user's view), file and external commands, calls with no reply, and a batch whose steps name each
  other (`"$0"` in a calls file is its own call 0); the description lists them. A picture taken from the session's
  starting camera (the user's, in the tab) is given the camera its reply names.

**V5 built 2026-12-20:**
- **`inspect.silhouette` and `inspect.compare_picture`**, upstream's commands ported as registry reads
  (`src/ops/silhouette.ts`, `src/ops/comparePicture.ts`, `src/ops/commands/`; ledger rows ported at the pin), their
  upstream tests ported in `tests/compare-picture.test.ts`. They answer from the runtime's design: the same in the
  tab and headless, and never behind it.
- **`sketch.picture`**, NuoCAD's own read (`src/ops/sketchPicture.ts`): one sketch plane square to it at a fixed mm per
  pixel; layers `image` (the canvases on the plane, at full opacity), `grid` (mm, major values written on the edges),
  `sketch` and `ids`; a `region` in mm and `mm_per_px` or `size`; the reply says how a pixel converts to sketch
  coordinates and which canvases were left out and why. Tested in `tests/sketch-picture.test.ts`.
- **`read` sends pictures as images:** a read whose value carries `images` (PNGs in base64) answers them as MCP image
  blocks, the JSON keeping their type and size; `nuocad-mcp`'s `read` reads a file named in `inspect.compare_picture`'s
  `reference` into the assets first. `tests/sessions/pictures` records all three reads.
- **The renderer parity test** (`tests/browser-parity.test.ts`): the real app served by Vite in a headless Chrome
  driven over the DevTools protocol with Node's own WebSocket (`tests/browser/chrome.ts`, no new dependency), the
  design opened in it, the picture taken through `tabViewEndpoint().render`, against `headlessViewEndpoint`: bodies,
  faces and edges from iso, faces from the front and sketch entities from the top give the same tags on the same
  entities within 2 px. It runs where a Chrome is installed (CI's Ubuntu runners have one; `NUOCAD_CHROME` names
  another) and is skipped elsewhere. About 8 s.
- **What it found, and fixed:** the tab sized its label pills by the system font and the software renderer by its
  bitmap font, so crowded labels collided differently; the tab's pills now take the bitmap font's width. Faces and
  edges were numbered by visible pixels, which the renderers count a few apart, so two edges of one length swapped
  numbers; and a ring's label went to its pixel nearest the middle, where top and bottom tie. Tags are now numbered
  by body name and index, size deciding only who gets room first, and a ring's label goes to its topmost pixel in
  the middle's column (`src/view/labels.ts`).
- **A picture, pick or fit right after a change waits for it** (the V0–V4 ship review's staleness item): each
  request carries the revision the agent's context has seen, and the tab answers once its store shows it, up to 3 s,
  a picture saying so in its `warning` when it does not.

Choices of the build, departing from the text above:
- **No `compare_picture` tool:** upstream's tool is `read` of `inspect.compare_picture` here, one tool fewer in every
  client's list; the picture reaches the agent as an image all the same.
- **The sketch-plane picture is a registry read,** not a `view` command: it draws from the design, not from a camera
  of the app's, so it answers alike in the tab, headless and in calls files.
- **F and E numbers changed meaning:** a picture's F1 is no longer its largest face, and a number is skipped when its
  entity had no room. `tests/sessions/agent-views` was recorded again for it (its reads' tags; the design unchanged).
- **Left:** the sketch form of the compare (how far drawn curves lie from the image's edges, `TODOS.md`), upstream's
  two JPEG-only compare tests (no JPEG encoder to draw them), and the label write order, which may still differ
  between renderers for entities of about one size (the tags do not).

**V7 built 2026-12-20:**
- **The waits and `Running`:** a tool call the tab has not answered in 60 s (an hour for `batch`) answers the refusal
  `Running`, naming the request id and what the call still does when it finishes (a read changes nothing, a change
  still applies), and the relay keeps waiting for the tab: the call's reply is kept for its session. Other requests
  (lists, resource reads) still answer as before: the kept list, or `Unavailable` past the wait.
- **`pending`, `cancel` and `running`**, answered by the relay itself and listed after the tab's tools
  (`src/mcp/longCalls.ts`): `pending {id?}` gives the session's oldest call (or the one named) as `done: false` with
  `running_s`, then once with its reply (the reply's content follows, pictures too), then `{pending: null}`;
  `cancel {id?}` asks the tab, and answers `removed`, a `Running` refusal with `cancellable: false`, or the reply of a
  call that finished first, with `cancelled: null`; `running` lists every outstanding call of every session, oldest
  first, with a session number (not its id), the command or step count, `running_s`, `waited_out`, `self`, never the
  parameters. The relay's instructions say what `Running` means.
- **`Busy`:** while a session has a call that answered `Running` and has not landed, its design changes (any tool
  not read-only and not a view tool) are refused `Busy` and not sent; reads, view moves and other sessions go on.
- **The tab's turn** (`src/ui/agent/link.ts`): the agent's design changes run one at a time in the tab, each waiting
  for the one before (the worker ran them in order anyway), so one still waiting can be removed. A client's
  `notifications/cancelled` takes the same path.
- **The debug window** shows a call that answered `Running` as running until its own reply lands, and then that reply.
- Tested end to end in `tests/bridge-long-calls.test.ts`: the reply through `pending`, `Busy` and a read meanwhile,
  another session's change removed, a running one not cancellable, the batch's longer wait, a client's cancel.

Choices of the build, departing from the text above:
- **`stopped` is never answered:** no runtime takes a cancel yet (the worker computes a change to its end), so a
  change already running answers `cancellable: false`. `stopped` waits for a cancel in the worker.
- **No `queued` in `running`:** the relay does not see the tab's line; a call waiting its turn shows as running.
- **No recorded session:** the three tools are the relay's, not registry commands, and calls files run without a
  relay; the end-to-end test stands in for one.

**V8 built 2026-12-20:**
- **The `ui` tool** (`src/mcp/ui.ts`), NuoCAD's own like `view`, `{id, params}`: `ui.click {at, button?, double?,
  modifiers}`, `ui.drag {from, to, via?, steps?, button?, modifiers}`, `ui.key {key, modifiers}`, `ui.text {text}`,
  `ui.intent {command}`. A point is `{x, y}` (CSS pixels of the window), `{world: [x, y, z]}` (through the user's
  camera) or `{sketch: [x, y]}` (on the open sketch). The reply gives the window points, the element the input went
  to and the app's state after (tool, dialog, selection count, revision). Listed by the bridge (and by `nuocad-mcp` in
  auto mode, V10); without a tab it answers `Unavailable`.
- **The tab's endpoint** (`src/ui/agent/input.ts`): `PointerEvent`s and their mouse twins at the element under the
  point, one an animation frame; a drag's moves and release go to the pressed element, as pointer capture sends them
  (a synthetic pointer's capture fails in a headless browser, so the endpoint lets that failure pass); keys to what
  has focus; typed text through the field's native value setter so React sees it; `ui.intent` calls the toolbar's
  `start`. A point behind the camera, outside the user's view or on no open sketch is refused `BadParams`.
- **The switch, as decided:** off unless development mode or Preferences › Compute › Agent access › "Let the agent use
  the mouse and keyboard" (`agentInput`, off by default); otherwise `Disabled` with that path as the fix. The debug
  window's token reaches only its own screenshots (`relay.look`), never the `ui` tool.
- **Input steps in calls files** (`RecordedInput` in `src/runtime/record.ts`): they replay in the app, in the browser
  lane (`tests/browser-input.test.ts`, the files in `tests/sessions/browser/`), through `src/ui/agent/replayInput.ts`,
  which sends calls through the store, input through the endpoint and checks reads' `expect`. The headless recorder
  refuses such a file, naming the lane. A read's `tolerance` compares its numbers within it. The debug window's Export
  writes `ui` calls as input steps and says where the file goes.
- Tested: `tests/mcp-ui.test.ts` (params, refusals, Export, the recorder's refusal, tolerance) and the browser lane's
  two sessions: a rectangle drawn with the Rectangle tool's two clicks and ended with Escape, and its corner dragged.

Choices of the build, departing from the text above:
- **Dialogs and keys replay in the browser lane too, not under happy-dom:** one replayer in the real app serves both,
  and happy-dom draws no viewport for a click to land on.
- **`ui.intent` starts a command** as its toolbar button does; upstream's `ui.intent` addresses its described-UI nodes,
  which NuoCAD has no counterpart of yet.
- **`nuocad-mcp --headless` (or with a design file) does not list `ui`:** it has no window and never moves to a tab; the bridge and `nuocad-mcp` in auto mode (V10) list it with or without a tab so tool names stay fixed across a move.
- **Box selection by `ui.drag`** since 2026-12-27 (`2026-12-27-selection-tools.md`): a drag from an empty spot draws the
  box. A held press (`ui.click` with `hold: true`) opens Select Other. The earlier drag session drags a corner.

**V9 built 2026-12-20:**
- **The range:** without `--port`, the bridge takes its config's port or the next free one of ten
  (`BRIDGE_PORT_RANGE` in `src/compute/bridgeProtocol.ts`, `listenInRange` in `src/bridge/portFile.ts`), and says
  which it took; `--port N` takes exactly N, and a failure names the range it tried.
- **The file:** `bridge-current.port` beside the state file, the port and a newline, written in one step for the
  owner alone (0600, its folder 0700), removed at exit only while it still names this bridge's port.
- **`--mcp-setup`** prints `--port`'s port, else the file's, else the config's, and says when the running bridge took
  another than its config's.
- **The tab's look** (`findBridge` in `src/compute/bridgeClient.ts`): when the agent link finds the bridge
  unreachable, the tab asks the other nine ports of the range (from the address set) for `/v1/health`, once while it
  stays unreachable, and Preferences › Compute offers the first that names `nuocad-bridge` (Use It sets the address;
  the pairing holds, the bridge being the same one).
- Tested in `tests/bridge-port.test.ts`, a real bridge process among them (the file written with the port it took
  past a held one, and gone after SIGTERM).

Choices of the build, departing from the text above: the file holds the port only, no process id (the port alone tells
two bridges apart); the tab looks only from the agent link, not from a compute job's failure.

**V10 built 2026-12-20:**
- **The bridge's headless runtime** (`src/bridge/headless.ts`, the relay's sessions in `src/bridge/relay.ts`): a call
  or resource read while no tab is linked runs on a CAD runtime in the bridge, loaded on the first such call, with the
  tab's tool names (the view tools drawn in software, `ui` answering `Unavailable`). Its first reply says the session
  works on the bridge's own design. When a tab links, a session that changed nothing there moves to it; one whose
  design change landed there is pinned to the headless design for the rest of the session, and its first reply after
  the tab linked says so. A new session goes to the tab. A session that has reached the tab (a call or a read the tab
  answered) never falls back to the headless design: when the tab goes (a reload), its calls answer `Unavailable` as
  before V10. A design change still running headless holds the move, and a read that ran headless while the session
  reached the tab leaves it there. A client sending `X-NuoCAD-Headless: no` with its initialize (`nuocad-mcp`) is the
  tab's from the start. `createBridge({headlessRuntime: false})` keeps the old
  `Unavailable` (two relay tests use it).
- **`GET /mcp/status`** answers `{name, linked, sessions}` behind the MCP client credential (no `Origin`): how a local
  program learns whether a tab is linked without starting an MCP session.
- **`nuocad-mcp`'s auto mode** (`src/mcp/auto.ts`, wired in `src/mcp/cli.ts`): with no design file and no
  `--commands`, `--tools` or `--headless`, it reads `bridge-current.port` and `bridge-mcp-token` beside the bridge's
  state file (the bridge's config's `stateFile`), asks `/v1/health` who listens there (no credential; since 2026-12-24)
  and then `/mcp/status`, and relays stdio to the bridge's `/mcp` when a
  tab is linked; otherwise it serves a headless runtime of its own and, before a later request (at most every 2 s),
  looks again and moves while no design change landed. The move closes the headless upstream, subscribes the same
  resources again, sends `tools/list_changed`, and its next reply says where it went. In the tab, a lost bridge session
  (a restart, an eviction) is opened again when the bridge has a tab linked: the call that found it gone answers
  `Unavailable` (side effects unknown), the next works, and `tools/list` answers the last list meanwhile; it never falls
  back to a design of its own. Requests that lose the session together share one reconnect (one new bridge session),
  and a closed connection, a failed fetch, or an HTTP answer that means the session or the bridge is gone (404, 401,
  403, 405, no MCP answer) counts as lost; any other status, a 500 included, is passed on. A move waits for every request still
  running on the headless upstream. A bridge session let go is ended (DELETE), and a session told it stays on its own
  design stops looking for the tab. The headless list in auto mode carries `ui` and `user`
  (`Unavailable`), `pending`, `cancel`, `running` (answering that nothing is pending), `nuocad://selection` and
  `nuocad://user/events` so the names match the tab's.
- Tested in `tests/bridge-headless.test.ts` (the bridge's sessions and `/mcp/status`) and `tests/mcp-auto.test.ts`
  (`bridgeAddress`, `tabLinked`, the front's start, move and stay, and the built-in `nuocad-mcp` over stdio with a
  state folder under a temporary `XDG_CONFIG_HOME`).

Choices of the build, departing from the text above: "design work" is a call that landed and that the tool's
annotations call a change (`readOnlyHint` not true, the view tools aside), so a refused change or a read never pins a
session; a `file` call counts (it is not read-only), as `doc.open` should. The bridge's headless runtime has no file
handlers (it has no design folder), so `file` answers `Unavailable` there. `nuocad-mcp` looks for a tab at most every
2 s, not before every call. With `--commands` or `--tools`, `nuocad-mcp` stays headless: the tab's list is not
filtered, and the names would change on the move.

**Bodies shown differently in one picture, built 2026-12-25** (upstream #34022 and #33939, read at
`0b976da3bc2406ccde5b057f049805e1a13a8ab6`):
- **`isolate`, `hide` and `opacity`** of `screenshot` and `view.render`, applied in that order: some bodies alone (those
  the user hid too), some left out, some drawn at 0 to 100 percent. They take body names and occurrence paths. A
  body's percentage multiplies with those of the places it stands in and with its appearance's own opacity. The design,
  the user's view and the user's hidden bodies stay as they are. A standard view of some bodies (`isolate`, `hide`) is
  framed on those it shows since 2026-12-30 (upstream #39831); before, it fitted the whole design.
- **One derived scene** (`src/view/shown.ts`) that the tab and the software renderer draw, label and pick, so the
  answers are the same in both (`tests/browser-parity.test.ts`, `tests/screenshot-shown.test.ts`). What shows through a
  faded body counts as seen and is labelled; a body the picture leaves out is not listed as `hidden`. `view.pick` in the
  last picture follows what that picture showed.
- **What lies on a body left out goes with it** in the tab's pictures: the agent's highlights and decals. The tint of a
  highlighted face or body is left out of a faded one too, which it would show solid; a decal stays on it.
- **`transparent: true`**: clear pixels where nothing is drawn. The tab leaves the background unpainted; the software
  renderer works them out from the picture over black and over white. Refused together with `labels`.

Departures from upstream: a body's own name means every place its component stands in, as the user's Hide and the labels
do (upstream: its first place); one place is named by its world name, `Block (Bracket:2)`, or by its path. `hide` takes
no sketches, planes or origin; `axes: false` leaves the origin out, and `grid: false` the ground grid. A pick still meets a faded body
first: hide it to pick what is behind. `source: "viewport"` refuses all four, since it is what the user sees. The debug
window's Look offers none of them.

**A picture cut open, built 2026-12-27:** every picture and pick shows the Section Analysis on show, and `section` cuts one
picture alone or leaves the section out of it (`src/view/pictureSection.ts`; `2026-12-27-section-view.md`).

## V11: the live 3D view in the chat (added 2026-12-23)

Asked by the owner on 2026-12-23 (the threads "MCP Apps for agent integration" and "Live previews in chat"): build the
live 3D preview and the visual highlights with MCP Apps, the MCP extension `io.modelcontextprotocol/ui`
(`github.com/modelcontextprotocol/ext-apps`, specification 2026-01-26). A client that supports it (Claude, ChatGPT,
VS Code, T3 Code, Goose) frames an HTML page a tool names below that tool's call; the page talks to the client over
`postMessage` (JSON-RPC) and can call the server's tools through it. Before V11 a user saw a design built headless only
as the PNGs the agent chose to take, and an agent's `view.highlight` showed only in an open app.

**What a user sees.** The agent calls `show_design`; below the call a 3D view of the design opens in the chat: Z up,
orbit, pan and zoom, the standard views and Fit, a list of bodies to show or hide, and full screen or floating where
the client offers them, in the client's theme. It follows the design while it shows: every change the agent (or the user
in the app) makes, and every `view.highlight`, appears within a second (within five after a minute without news). While
the design has changes no file holds, it says "Not saved". Highlights look as in the app
(`AgentMarks.tsx`): faces and bodies tinted in the agent colour, edges a rimmed line, corners dots, a sketch's curves,
a plane's outline, a construction axis or point, the agent's note beside them. Clicking a body (⌥), a face, an edge,
a corner or a sketch curve lights it in the selection colour (⇧ adds) and sends it to the model, with its ref, for
the user's next message. "Chamfer these 2 mm" needs no picture and no label table. The app's own selection is never changed.

**How it is built.**
- **`_meta` through every layer** (`src/mcp/apps.ts`, SDK-free): `ToolDef._meta` and `ResourceDef._meta` are listed as
  they are (`listTools`, `resourceList`, and each `resources/read` content, where a client reads an app's sandbox);
  `defineTool` and `wrapTools` keep them. Every client is listed every tool, those whose `_meta.ui.visibility` leaves
  out the model too: keeping them from the model is the client's part in the extension. The first build listed them only
  to a client naming the extension in `capabilities.extensions`, and the view stayed empty in T3 Code (2026-12-23):
  Claude Code
  2.1.354 names no extension, yet keeps app-only tools from its model and hands them to T3 Code, which refuses a
  view the call of a tool that was not listed. `modelTools` leaves them out for a caller that gives a list to a model
  itself (the debug window's "as a model sees them"). Everything else in a reply (text, `structuredContent`, the
  PNG of `screenshot`) is as before, for every client.
- **Two tools in `viewTools`** (`src/mcp/view.ts`), both read-only, so a client runs the view's calls without asking:
  `show_design` (`_meta.ui.resourceUri: ui://nuocad/viewer.html`; params `view`, `refs` to frame; its reply is a few
  lines, which is all a client without apps shows, and says to take a screenshot there) and `design_scene`
  (`visibility: ["app"]`; the scene as JSON, its meshes as base64 of their bytes; `since: <key>` leaves the scene out
  while the key holds, so a poll is a few hundred bytes). `show_design` is a tool of its own rather than `_meta` on
  `screenshot` or `view`: an agent takes many screenshots to check its work, and each would open a view in the chat.
- **The scene** (`src/view/scenePayload.ts`, the view core, wire format in `src/mcp/app/scene.ts`): the bodies with
  their looks (appearance.*), hidden-in-the-app flags and each face's, edge's and corner's `{step, role}` and label;
  where a body or a sketch of a component stands (`path`, the occurrence ids from the design down, and `place`, what
  that is called where there are several); the display meshes; the sketches the viewport shows (the open one, and the
  finished ones no feature used up) as world polylines, 3D curves included (the snapshot has those where the component
  is built, so the scene moves them to where it is drawn); apart from them the used-up ones (`usedSketches`), which the
  view draws only as the agent's mark, as the app does; the construction planes and axes as the Home view sizes them
  and the positions of construction points; which design it is (`Snapshot.design`); the key (that, the revision, meshes
  and looks, the bodies' measures, the sketches' planes, points and curves, the construction geometry, what is hidden,
  the open sketch); and the marks, resolved with `resolveRef` as the app resolves them. A
  `ViewEndpoint.scene(since, revision)` answers it: the tab's from its store and `useAgentMarks`
  (`src/ui/agent/view.ts`), a headless runtime's from its snapshot (`src/view/headless.ts`).
- **Highlights without a tab**: `HeadlessView` keeps the refs `view.highlight` lit (resolved again whenever the scene's
  key changes, so they follow the design, next) and the reply says they show in the live view only. A server that does
  not give that view (`nuocad-mcp --tools` without `show_design`, `headlessViewEndpoint` with `liveView: false`) refuses
  `view.highlight`, as before. On a body that is hidden in the view no mark is drawn: a click there picks what lies
  behind. This departs from V4's "no one is looking: nothing to light": with V11 someone may be.
- **An older ref finds its entity** (`src/view/names.ts`; the app's marks and `view.fit` too). A face's ref names its
  body's latest step, so a chamfer made `{extrude, top}` `{chamfer, top}`, and a face lit before it went dark (found in
  the first run in T3 Code). Commands find an older ref's entity by its place on the body; a view has the names alone,
  and follows one from step to step. The snapshot says, per step, each body it changed and which bodies that was built
  from (`Snapshot.built`, kept for undone steps while the runtime runs), and names are compared in full, the maker's
  step in front, as a boolean writes them. What a step cuts apart, the kernel numbers (`top`, `top#2`), and it notes the
  name each had before (`FaceInfo.of`), so the snapshot says what every numbered piece was before the step
  (`BuiltBody.was`). So a face a later step split is every piece of it, through further cuts and moves too, and never
  the piece of another face that took its number. The place tells which edge or corner between the same faces is which,
  of those on the body that both faces were on: the same midpoint, or for straight edges a stretch in common, so an edge
  that a flush join makes longer is still that edge, and the one the join brings beside it is not. Of a curve there is
  the midpoint alone, so a new edge that goes on along a picked arc, between the same faces, is taken for a piece of it
  (a fillet of the edge where a boss meets a plate's side makes one); without that rule the second half of a hole's rim
  that a slot cuts in two would be lost. Where neither tells, none is found: a view never lights a neighbour. Two faces
  in one plane that a join merges are one face from then on, under the name the kernel keeps; it notes the other
  (`FaceInfo.also`), so either is found as the one they became, and that one as both when the join is undone. A tool
  that a cut only touched has a face in the same place too, but it looks the other way, and is not taken for one with
  it. A piece of it, or what a later step left of it, may have been of either body, and no name says of which, so it is
  not found once the join is gone. Of an intersect or a cut with a body that has a face in the same place, the record
  says when it left only a part of one (`part` in `was`). An intersect with several tools joins those first, and nothing
  says which tool's part of such a face it kept, though it names the face after the first of them (`FaceInfo.mixed`): a
  tool's face is not found there. A corner may have the role of an edge or a face (where a hole's rim closes, or where
  an open sheet's one face ends), so the record keeps the names of corners apart, and a ref that says which of the two
  it means (`{vertex: …}`) finds that one alone. An open edge has one face, whose corners say how far it reaches. Where
  a second Unstitch opens another edge beside the same face, both have one full name: the record says so (`Told.twice`,
  an empty list in `was`), and neither is found by it. A face that an Unstitch takes out is found on the body it made. A
  role that its step never gave names nothing, though a body joined later may have it (`roleGiven`). A wall that a tool
  cut and was kept has the name of the tool's own wall, and is not taken for it. Where a tool is used on a body a second
  time, both have the name before the step: the face in the same place is the one, and the record says whose it was.
  Compared with the commands' own search (`faceIndexOn`) at up to 22 revisions of each of the 131 designs in
  `tests/sessions/`, on 2026-12-23: 18,722 faces both found, each the same one. Compared with the geometry through
  random slots, pockets, bosses, chamfers, moves and undos the same day: about 50,000 lookups of faces in 66 designs,
  every one the pieces of its face.
- **Edits of earlier steps.** Deleting or editing a step makes the steps after it number the pieces of a cut face anew,
  so `top#2` may be another piece than before. A highlight and a pick therefore keep what the steps had built when they
  were made (`Snapshot.built` of then), and each step's record of then is compared with the one of now (`names.ts`
  `stands`). Where they differ, the name is followed back to the last step that is as it was, and forward from there. A
  piece followed back to its whole face is that face only while the body is as it was before the cut, as after an undo.
  Where a later step is left, or the cut is there again another way, nothing is found, though one piece may be left:
  that one may be the neighbour, with the piece itself cut away, and no name says so. For this the record names the
  whole of what a step itself makes in pieces too, as a slot's wall across an earlier slot. The bodies whose names a
  step took without using them up are in the record too (`BuiltBody.beside`: the original of a copy, the body whose
  faces a surface was offset or thickened from, a tool that a cut kept), as an edit of those numbers the pieces of this
  one anew, and so is the file an import reads (`BuiltBody.source`), whose faces are named by their numbers in it: after
  an update of a linked file they are other faces, and a pick or a highlight on the import, or on a copy of it, goes. A
  highlight or pick also stays on the bodies its step had changed when that step is edited to change others. A ref an
  agent sends later has no record of then, and means what its step names now. With earlier steps edited and deleted at
  random as well (311 designs, 184,000 lookups of faces), none was found as another face. Repeated on 2026-12-24 with
  picked edges, flush joins, joins with the mirror image and kept tools (about 400 designs, 245,000 lookups of faces,
  310,000 of edges): none was found as another face or edge. And once more the same day with two and three bodies at a
  time, their joins and mirror images deleted again and tools used twice (550 designs, 82,000 lookups of faces and
  edges): all that was found lay on the face or edge that was picked, or was a piece of one it had become part of. A
  last run, of picks held as below with open edges, intersects and sketches on faces as well (over 1,200 designs,
  307,000 lookups), had one report, which is meant: a pick is the face, not the spot on it. Of a face that a cut, a join
  or an intersect had left a part of, the pick is the whole face once that step is deleted, and whatever later steps
  leave of it, though they may take away just the part that was clicked. More runs, with several tools at once and more
  intersects and deletions, found three things taken for what they were not: what an intersect left of a joined face,
  the edge beside the wall of a tool used twice, and the wall of a tool that a cut only touched. With those fixed, about
  3,300 designs and 700,000 lookups gave reports of that one kind alone.
- **A `view.highlight` that waited gives way** (`src/ui/agent/view.ts`): it waits up to 3 s for the app to show the
  caller's last change, and when a newer call came meanwhile, or the app opened another design, it lights nothing and
  answers `Busy`.
- **What is lit is held by names that last** (`src/view/refs.ts` `heldRefs`). A face, an edge or a corner is held by the
  role and the step the agent gave, with the maker of each body it was found on, as a step may have given that role on
  several. So what an older ref names stays lit as long as anything of it is left: lit as the pieces a slot had cut it
  into, a face went dark when the slot was widened over one of them. Where the agent gave a number, which another face
  takes when the step is edited, it is held as a pick is, by its body and its full name there. When a body, construction
  plane, axis or point is lit by name, `view.highlight` keeps the step that made it (`BodyView.maker` for a body),
  since another may take the name. The body stays lit through a rename, goes dark when a join takes it in, and is lit again
  when that is undone. A plane named like a step's id is not taken for that step's. The view's own memory of which
  bodies the user switched off, and its picks, hold the same step.
- **All of that holds within one design** (`Snapshot.design`: another after Open, New Design, or in another runtime). A
  copy of a file has the same step ids, and so has every recording, so ids alone would carry a pick, a highlight or a
  switched-off body over to something the user never meant. In another design they go, and the view frames it anew. What
  the user switched off is kept by the design, and is off again when the app has played a replay of another file.
- **The viewer** (`src/mcp/app/viewer/`): three.js with `OrbitControls` and fat lines, an orthographic camera as the
  app's default, the host protocol written out (`host.ts`: `ui/initialize`, `tools/call`, `ui/update-model-context`,
  `ui/request-display-mode`, size changes, theme variables) rather than `@modelcontextprotocol/ext-apps`, whose `App`
  needs the SDK and zod in the page. It polls `design_scene` while it is visible, as the extension has no push from
  server to view (`pace.ts`): every second, every five once a minute passed without a change or the user at the view,
  four seconds after an error. It draws only when something changed (`view3d.ts` `render`), so an open chat costs no
  graphics power.
- **Bodies and sketches too large to send** (`scenePayload.ts` `MAX_SCENE_CHARS`, 9 million characters, below Claude
  Code's 10,485,760): the largest are left out and named (`ScenePayload.omitted`), in the view and in `show_design`'s
  reply; the used-up sketches go first. Without that the answer never arrived, and the open app encoded the whole scene
  again every few seconds. Each body and sketch is measured as it is sent, its refs and labels too. `built` takes at
  most a quarter (the last of 40 slots across a plate adds 2,600 characters): past that the names that the older steps'
  pieces had are left out, with a digest in their place (`BuiltBody.unsure`) that tells when an edit changed them, and
  the view follows no ref through those.
- **A pick follows its entity** (`src/mcp/app/scene.ts` `followPicks`). A change numbers a body's faces anew, so after
  each change the view finds a pick by its ref, as a highlight is found (on the body that took it in, and back again
  after an undo), and a body by the step that made it, and tells the model its new ref. A face that a cut splits is
  every piece of it, as a highlight is: nothing says which one the user meant. While the open app plays a replay,
  picking is off: a ref of an earlier step or another file may name something else in the design the agent works on. The
  user's picks are back, followed, when the replay ends. When the cut is undone, the pieces are the one face again: a
  ref of an undone step is followed back to what the entity was before it. The view holds each pick with the scene it
  was clicked in (`HeldPick`) and follows it from there every time. Followed from change to change, it took in the face
  that a join made one with it, and kept that one after the join was undone. A pick on a component that stands in
  several places is one in the place that was clicked: lit there alone, followed there, and told to the model with its
  `path`, which a sketch's plane and a projection take beside the ref. It goes along when an occurrence on the path goes
  into another component (`ScenePayload.placedIn` says which component each is placed in), and goes when its place does,
  though the other copies of an assembly have the same occurrences in them. What the user switched off is held by the
  path too, as another copy may take the number of its place. A sketch's curve is held with the step that drew it
  (`SceneSketch.curves[].by`), as an undo gives its id to the next curve. Of a component in several places a sketch is
  drawn at one, the active place or else the first, so a pick on it has that place's `path`, and goes when the sketch is
  drawn at another. The model gets such a curve as `{sketch, curve}`, the form of a projection, a sweep's path and a
  revolve's axis. A pick that names nothing any more goes. The model gets a ref as a command takes it (`commandRef`):
  the role, or the number where there is no role, never both. What no command can name (a pipe's seam, which has only a
  number by its place) comes without a ref and says so. So does a face, an edge or a corner whose role its step also
  gave on another body, where a command takes the first body that has it (`SceneName.shared`): one cut through two
  bodies names its walls alike on both. Of about 670 random designs (2026-12-24) no ref the view gave led a projection
  to another entity; the refs as they were before did 8 times in 200 designs. It gets how many entities are picked and a
  line for each of the first 200 (`src/mcp/app/viewer/context.ts`), as a grid of slots may leave hundreds of pieces; the
  view keeps them all. When the client does not take the clearing of a pick, the view says that the agent may still have
  it, and the next click beside the design tries again.
- **A click picks only what shows there** (`view3d.ts` `pick`): a corner, an edge or a curve counts where no body covers
  its own point, looked up along the sight line, so a sheet of 1 mm covers what lies under it. One thinner than
  0.02 mm does not (`TODOS.md`). (The app allows 2 % of the design's size, as upstream does.)
- **Changes no file holds** (`SceneAnswer.unsaved`). `nuocad-mcp`'s design is in the server's memory, and a client may
  start the server anew at any message (T3 Code does after a change to its settings), which in the first run lost two
  changes without a word. The view says "Not saved" from the first change to the next `file.save`, and "Changes lost:
  revision N was not saved" when a design with a lower revision takes the place of an unsaved one (not while the tab
  plays a replay, `SceneAnswer.replaying`, whose steps are earlier revisions; a file with as many revisions or more is
  not noticed, since the page can't tell it from a file opened after a save between two polls: `TODOS.md`). For a design
  no app shows, `show_design`'s reply says it too, and the server instructions tell the agent to save each finished
  piece of work (`FILE_INSTRUCTIONS`, where the server can save). Nothing is saved by itself (the owner's decision,
  2026-12-23): the agent or the user names the file.
- **The polls are not the agent's calls.** They go through the agent's session, so the relay (`sceneCall`) and
  `nuocad-mcp`'s auto front answer them apart: they never move the session to a tab, never take a note meant for the
  agent ("This session moved to the NuoCAD tab"), are kept for no `pending`, and stay out of the debug window and the
  tab's status chip. So with `nuocad-mcp` the view changes to the tab's design at the agent's next call, not
  when a tab links; through the bridge it does so at once.
- **One HTML file, no network** (`scripts/lib/mcpAppViewer.ts`): Vite builds the viewer into one minified IIFE with
  three.js inside (~610 kB) and wraps it in a page. The plugin `mcpAppViewer()` makes it the module
  `virtual:nuocad-mcp-viewer` in the package build, the desktop app's main process and vitest; running from the sources
  under bun, `src/mcp/app/viewerHtml.ts` builds it on the first read. The resource (`src/mcp/app/resource.ts`,
  `text/html;profile=mcp-app`) asks for no domains (`_meta.ui.csp` empty) and the three display modes.
- **Who serves the HTML**: `nuocad-mcp` (when `show_design` is served), and the bridge's relay and the desktop app's
  agent server for every session, tab or none: the relay answers `ui://nuocad/viewer.html` itself and adds it to the
  resource list, so the app's bundle carries no second three.js. nuocad.com may be newer than the user's bridge: the
  relay names its pages in `hello`, and the tab lists `show_design` and `design_scene` only where the page is served.
- Tested in `tests/mcp-apps.test.ts`: `_meta` on tools and resources through the value layer, the SDK server, the auto
  front and the relay; the app-only tool listed to a client that names no extension, and answered; the HTML served,
  self-contained; the scene's meshes decoding to the runtime's, its refs, its key, what the user hid; highlights without
  a tab, resolved, cleared, a refused one keeping the old; the relay forwarding the scene to a linked tab; a pick after
  a join and a cut. `tests/mcp-auto.test.ts` and `tests/bridge-headless.test.ts` hold that a poll takes no note.
  `tests/browser-live-view.test.ts` runs the page in a headless Chrome, framed by a stand-in client in a sandbox that
  allows no network: it draws, polls, shows and clears a highlight, sends the clicked face to the model and keeps to it
  after a fillet, keeps a highlight through a chamfer and a join, says what is not saved, slows down when idle, and
  picks what the user sees. `tests/view-names.test.ts` holds what an older ref finds, `tests/nuocad-mcp-saves.test.ts`
  what the server says of unsaved changes, `tests/live-view-pace.test.ts` the polling.

**Beside `DesignViewer`** (`nuocad/viewer`, the read-only React component built 2026-12-22 on the branch
`feat/read-only-viewport-panel`, on top of PR #89; neither is in `main` yet). Both show a design without editing it, for
different hosts: `DesignViewer` goes into a React app that has a `Snapshot`, draws in software, and has visual styles, a
compass, projection settings and PNG capture, but no picking and no agent highlights; this view goes into a chat's
sandbox, where it has to be one file, reads its design over MCP, draws with WebGL, and is there for pointing. Kept apart
for now, since putting `DesignViewer` in the page would add React and lose picking and the highlights. Once both are in
`main`, one viewer could serve both hosts: open decision 5.

**Agent parity.** The view changes no design: everything it shows comes through `design_scene`, a tool any MCP client
can call, and what the user picks reaches the model as refs a command takes. Turning, hiding a body there and the picks
are the view's own state, as an agent's camera is its own.

**Open decisions for the owner** (built as recommended; each is a small change):
1. *Polling* *(Decided 2026-12-23)*: every second, and every five after a quiet minute. The extension gives the view no push. A
   poll that finds no change carries only the key and the marks, but one minute of them was 638 kB of T3 Code's trace log.
2. *The app-only tool listed to every client* (built, changed 2026-12-23 after the first run in T3 Code) or hidden from
   those that do not say they show apps: hiding it left the view empty with Claude Code in T3 Code (above). The price: in a
   client that ignores the extension the model sees `design_scene` and could call it, for meshes it cannot use; its
   description says not to.
3. *Editing from the view* (not built): sliders for the design's parameters and Undo, through mutating tools the client
   asks the user to allow (`callServerTool`), is the next step the MCP Apps analysis proposed.
4. *Checked by hand in a client* (done 2026-12-23 in T3 Code with Claude Code 2.1.354 and `nuocad-mcp`): the owner turned
   the view, saw the agent make a pin higher, clicked a face and had it chamfered. It led to every client being listed every
   tool, and to refs that follow, "Not saved" and the slower idle polling (above). Not tried: Claude's own apps, VS Code.
5. *One viewer for the chat and for embedding apps* (not built): give `DesignViewer` the picks and highlights of this view
   and a WebGL drawing path, or give this view its visual styles, compass and projection settings. Recommended: the
   second, after PR #89 lands, taking what draws nothing (`src/view/settings.ts`, the navigation defaults) as shared code.

## V12: asking the user, and events for what they do (added 2026-12-27)

Asked by the owner on 2026-12-27: MCP events for the user's selections, parameter changes and the like, so that an
agent can ask the user to select the part or face to modify, or to drag or type a parameter to their liking, and go on
from there; by the MCP Events extension (`https://modelcontextprotocol.io/extensions/events/overview`). Before V12 an
agent could read the selection when it thought of it (`selection.get`, the note on replies), but could not ask for one,
could not wait, and heard of a value the user changed only as a stale revision.

**What a user sees.** The agent calls `user.ask`; a card opens over the model with the question. For a pick, the
selection mode and filters are set to what is asked (`component` accepts a placed component, kind `occurrence`), what is
selected shows on the card, and Done can be pressed once enough is picked (at most 64 picks). For a value there is a
slider and a field; the design previews it as it is dragged. Done waits for edits under way, refuses a value that would
break another step or push another asked value past its limit (saying why), lands the values as one undo step, and gives
the agent what the design then holds; Decline tells it no; a note can go along. The app bar's chip says that the agent
asks. The user can go on working beside the card.

**How it is built.**
- **The `user` tool** (`src/mcp/user.ts`, no SDK). `user.ask {prompt, pick?: {kinds?, min?, max?}, values?, wait_s?}`,
  where a value is `{parameter}` or `{step, param}` with `label?`, `min?`, `max?` and `by?`; `user.answer` waits on,
  `user.withdraw` takes a request back, `user.events` answers what the user did since the last read. Faces carry the ref
  a command takes (`{step, role}`), or `ref: null` when no command can name the face (another body has a face of the
  same name); the answer also carries the values with what they were, the note, and the revision. Without a tab it
  answers `Unavailable`. The values of one request are all parameters or all of one step, so that they land as one
  change.
- **A wait ends within 50 s** (45 s unasked; `user.events` defaults to 0 s), below the relay's 60 s and what Codex gives
  a call. The request stays open; until its answer is read, the replies of the agent's other calls say that it is there
  (`withUserAnswer`).
- **One request at a time** (`src/ui/agent/ask.ts`, the card `src/ui/viewport/AgentAsk.tsx`): a second session gets
  `Busy` (and so do overlapping requests while preparing, a replay, a starting runtime, another design opening, or a
  Done already landing). Another design, or a step that goes, closes a request with the reason. Withdrawing a request,
  or replacing it with a newer one of the same session, emits no event. The mode and filters go back to what they were
  unless the user changed them meanwhile.
- **The feed** (`src/ui/agent/events.ts`): the latest 200 events, each `selection`, `change`, `design` or `answer`, with
  a cursor (50 per page). Only what the user does is told: what runs for an agent is marked (`agentActs`), the `ui`
  tool's input, `select.*`, and `doc.open_link` too. A selection is told once the user pauses for 250 ms (`count`,
  `kinds` of everything selected, and the first 64 `items`). A change names the command, lists at most 32 values with
  what they were (`values_left_out` names the rest), and cuts long texts at 200 characters.
- **As a resource**, `nuocad://user/events` and `nuocad://user/events/{since}`: the tab tells the bridge (`changed:
  "user"`), and a client that subscribes hears of it, over HTTP too.
- **As MCP Events** (`src/mcp/events.ts`): `selection.changed` (narrowed by `kinds`), `parameter.changed` (`parameters`,
  `steps`), `design.changed` (`commands`), `design.opened` and `request.answered` (`ask`; states `answered`, `declined`,
  `closed`), over `events/list`, `events/poll` and `events/stream`. Each event type is registered with the SDK's
  cursor-based `check`, with the app's feed (`nuocad://user/events`) as the single source — nothing of the feed is
  buffered in `nuocad-mcp`. A subscription's cursor holds the feed's own cursor and time, so resuming from a cursor
  misses nothing the feed still holds (200 events), a gap or reload is told as `truncated`, and a subscription opened
  before a tab links hears from that time on once one links. `nuocad-mcp` follows resource update notices while any
  subscription is open and re-reads on a notice or every 5 s. A session that changed a design of its own, or runs with a
  design file or `--headless`, is refused a subscription with the reason.
- **SDK v2 in one place.** The extension belongs to protocol revision 2026-07-28 and came with the MCP SDK's v2.
  `nuocad-mcp`'s stdio front (`src/mcp/auto.ts`) uses it, answers clients of the older revisions as before, and has it
  bundled (about 1.1 MB); the rest stays on v1, the optional peer a host installs (open decision 3 below).

**Not over the bridge's HTTP address.** The new revision has no sessions, and the bridge keeps each agent's camera, its
pending calls and its request to the user by session. So a client connected to `http://127.0.0.1:8765/mcp`, or to the
desktop app's address, has the `user` tool and the resource but no `events/*` (`TODOS.md`).

**Agent parity.** The card's buttons, slider and field are the user's side of the conversation, so no tool answers for
the user; an agent does the same by `amend` or `select.set`. (The `ui` tool, where the user turned it on, can click there
as anywhere.)

**Tested** in `tests/agent-ask.test.ts` (the request, the feed, what is an agent's), `tests/mcp-events.test.ts` (the
extension with a client of the new revision, and one of an older), `tests/library.test.ts` (the bundled SDK serves
stdio) and a step of `scripts/package-check.sh` (`events/list` against the packed command). By hand on 2026-12-27: the
card in a headless Chrome, and the built command connected to Claude Code 2.1.358 on the new revision with the
extension seen. Not tried: a live subscription in Claude Code, which takes a signed-in interactive session.

**Open decisions for the owner** (built as recommended):
1. *Events over HTTP* (not built): give the bridge the new revision too, with something in place of the session to keep an
   agent's camera and request by. Recommended: wait until clients over HTTP use events.
2. *What is told*: selections, changes, another design, answers. Camera moves, hovering and what is typed in an open
   dialog are not. Recommended: leave it so; they would wake an agent for nothing.
3. *Bundling `@modelcontextprotocol/server` (SDK v2, 2.6.0) into `nuocad-mcp`* (built; departs from the decision of
   2026-11-22 in `docs/plans/2026-11-22-mcp-library.md` that the MCP SDK stays an optional peer dependency): the MCP
   Events extension exists only in SDK v2, while `nuocad/mcp/server`, the bridge and embedding hosts stay on the v1
   optional peer `@modelcontextprotocol/sdk`. Bundling v2 (a devDependency, about 1.1 MB in `dist/lib/nuocad-mcp.js`,
   with its third-party notices in `NOTICE`) lets `nuocad-mcp` offer MCP Events without adding a second peer dependency
   for every host. Recommended: keep it bundled in `nuocad-mcp` alone until the rest of NuoCAD moves to SDK v2.

Each step lands with its tests (porting guide §10): V0 and V1 with a fake tab in vitest (an endpoint that answers
the relayed requests from a headless runtime), V2 and V3 with the view handlers tested against a stub canvas and
checked by hand in the browser, V4 with label-table goldens.

## Ledger and upstream

- The `view.*` rows (`view.apply`, `view.save`, `view.fit`, `view.pick`, `view.list`, `view.home`) move from
  `not_started` to ported in V3, with NuoCAD's additions noted in the row: `view.highlight`, the label kinds beyond
  bodies, `ref` on labels and picks, the agent canvas: in a bridged session the view commands move the agent's own
  camera unless `target: "user"` (upstream's move the user's viewport).
- The MCP-only tools (`screenshot`, `compare_picture`, `agent_cursor`) and `selection.get` are not catalogue rows today;
  each gets a line in `docs/cad-api.md` §6, with the upstream commit it follows, in the step that builds it.
- Angles: NuoCAD's camera takes degrees, as every NuoCAD parameter does (porting plan, decision on units); upstream's
  `camera` takes radians. The adapter converts; the ledger row says so.

## Out of scope

- A headless agent that renders without the tab before V4.
- `view.select` (the agent setting the user's selection); built 2026-12-27 as `select.set` (`2026-12-27-selection-tools.md`).
- Video or streamed frames to the agent; pictures are taken on request.
- A sync server and its lease (design.md); the bridge keeps the executor tab in memory.
- Images the agent sends into the design beyond what `canvas.insert` does today.

## Decisions

All taken by the owner on 2026-12-19:

1. **The web edition's MCP endpoint is the local `nuocad-bridge`**, as design.md decided: calls and pictures stay on
   the machine. The forwarder stays free of anything bridge-specific, so the NuoCAD server can host it later for cloud
   agents, once the sign-in server runs.
2. **The tab links to the bridge with a fetch stream down and POST up** (after GATE-LOCAL-BRIDGE passed with both it and a
   WebSocket): no new dependency for the bridge, the token in `Authorization`, the bridge's
   checks as the compute jobs have them. This amends design.md's WebSocket (its "Local MCP in browser and Electron"
   section says so); the WebSocket stays the fallback, its framing in `scripts/gates/local-bridge/websocket.ts`.
3. **The debug window is a page the bridge serves (`/debug` beside `/mcp`), opened in a new browser tab.** It sees every
   call and reply as the MCP client got it, and lives on while the app tab reloads. Electron's main process serves the
   same page.
4. **`screenshot` renders the agent canvas by default** (`source: "model"`, upstream's headless default), from the
   agent's camera or the `view` or `camera` given; `source: "viewport"` shows what the user sees. This follows from
   decision 5.
5. **The agent looks through its own canvas, and may move the user's view to show its work.** Its view commands move
   the agent canvas's camera; `target: "user"` moves the user's, animated, for instance when construction leaves the
   user's frame (the `userView` counts say when). A preference turns that off. This departs from upstream's bridged
   mode, where every agent view moves the user's viewport.

Taken by the owner on 2026-12-20, after comparing upstream's `--control PORT` channel:

6. **Four features of upstream's control channel join the plan as V7 to V10** (above): `pending` and `cancel` for long
   calls, UI input for tests and debugging, a port discovery file, and the move from a headless session to the live
   tab while no design work happened. MCP stays the whole way down, in Electron too: no separate control API.
7. **The bridge runs a headless runtime while no tab is linked** (V10), against the plan's recommendation to keep it a
   forwarder: an agent connected to the bridge before the app is open works headless, and moves to the tab when one
   links, as long as it has done no design work.
