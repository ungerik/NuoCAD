# Compute: providers and the local bridge

NuoCAD calls software too heavy for the browser through one interface, `ComputeHost` (`src/compute/`). The first
task is `svg.vectorize`: a canvas's picture drawn as an SVG by the `baidu/Unlimited-SVG` model, then inserted with
the Insert SVG dialog, placed on the picture. Wingwright's aerodynamics (`aero.*`, an AeroSandbox runner in Python)
come later through the same interface. The plan is `docs/plans/2026-12-13-plan-scans.md`, P6. The same `nuocad-bridge`
also relays a local agent's MCP calls into the NuoCAD tab that turned on Agent access, and serves an MCP debug window
("MCP relay" and "MCP debug window" below; `docs/plans/2026-12-18-agent-views.md`).

```
 app (browser)                                   elsewhere
 ─────────────                                   ─────────
 Canvas › Vectorize with Unlimited-SVG...
   pad the picture (canvas 2D) ──► ComputeHost.run({kind: "svg.vectorize", input: {image}})
                                     ├─ hfEndpoint ──HTTPS──► Inference Endpoint (vLLM, /v1/chat/completions)
                                     ├─ hfSpace ─────HTTPS──► akhaliq/Unlimited-SVG-ZeroGPU (Gradio API)
                                     └─ bridge ──127.0.0.1──► nuocad-bridge ─┬─ openai-chat ──► vllm serve (local GPU)
                                                                             └─ subprocess ───► python3 runner.py
   the SVG ──► map back onto the canvas ──► Insert SVG dialog (plane, at, scale, angle, filter) ──► OK: the log
```

The log records what Insert SVG inserts: the SVG text and its placement, as for a file picked from disk. It never
records the model call, so a design replays and opens offline, and the same everywhere.

## Providers

Preferences › Compute & MCP › Compute provider chooses one:

| Provider | What it calls | Token | Notes |
|---|---|---|---|
| HF Endpoint | an Inference Endpoint you deploy, OpenAI-compatible `POST <url>/v1/chat/completions`, streamed | your HF token, as `Authorization: Bearer` | the fastest; billed per hour while it runs; scaled to zero it takes minutes to wake ("cold") |
| HF Space | the public Space `akhaliq/Unlimited-SVG-ZeroGPU` through its Gradio HTTP API | optional HF token: the Space's ZeroGPU time is billed to your account's quota instead of the small anonymous one | free, queued, slow for a large drawing, and its API may change |
| Local bridge | `nuocad-bridge` on `127.0.0.1:8765`, which forwards to a local `vllm serve` or runs a program | the token pairing gave | needs your own NVIDIA GPU for Unlimited-SVG; runs `aero.*` and any other kind its config names |

Hugging Face has no serverless route for this model (checked 2026-12-13): `router.huggingface.co` does not serve it.

Errors have one class each, with a message that says what to do: `not_configured` (no provider or required setting),
`auth` (the token was refused), `quota` (rate
limit, ZeroGPU quota, payment), `cold` (an endpoint scaled to zero is starting: try again in a few minutes),
`timeout` (no answer within the limit, 30 minutes in all and 3 minutes of silence), `malformed` (no SVG in the
answer, or one cut off at the token limit), `network` (the request did not get out: offline, CORS, or Chrome's Local
Network Access; the message suggests the bridge), `too_large`, `server`, `unsupported` and `cancelled`. A token is
never in a message: each text shown is passed through a redaction of the tokens held and anything shaped like one.

### CORS

The browser calls the Hugging Face hosts itself. Checked 2026-12-13 with a preflight from a foreign origin:

- `*.endpoints.huggingface.cloud` answers the preflight and every reply, errors included, with
  `Access-Control-Allow-Origin` set to the caller's origin and `authorization, content-type` allowed. Nothing blocks
  the browser.
- `*.hf.space` does the same, for the Space's `/upload` and `/gradio_api/...` routes.

A host that does not allow the app's origin shows as a `network` error whose message says to run the bridge, which
calls it from Node, where CORS does not apply.

### HF Space

The Space `akhaliq/Unlimited-SVG-ZeroGPU` (`https://akhaliq-unlimited-svg-zerogpu.hf.space`, a `gradio.Server` on
ZeroGPU A10G) offers one endpoint, `/generate`. As NuoCAD calls it (`src/compute/hfSpace.ts`):

1. `POST /upload` with the padded PNG as the raw body (`Content-Type: image/png`) → `{"url", "path"}`.
2. `POST /gradio_api/call/v2/generate` with `{"image_path": path, "temperature": 0, "max_tokens": 30000,
   "partial_svg": ""}` → `{"event_id"}`.
3. `GET /gradio_api/call/v2/generate/<event_id>`: server-sent events. `generating` and `complete` carry
   `["<json text>"]`, where the JSON is `{"add": "<text>", "tokens": n}` (more of the drawing),
   `{"done": true, "tokens", "limit", "prompt_tokens"}` or `{"error": "..."}`. An `error` event with data `null` means
   the stream dropped; gradio's own `error` events carry its message (a ZeroGPU quota refusal among them).
   `heartbeat` events keep the connection open.

One call gets about 120 seconds of GPU. A drawing that needs more ends a call with `done` before `</svg>`; the next
call sends the text so far as `partial_svg`, and the Space continues it, as its own page does. The model sometimes
starts again with `<svg` instead of continuing; NuoCAD then follows the new drawing (up to 5 restarts). It stops after
16 calls, or after a stream drops twice with nothing new. The token, when set, goes on every request.

The Space pads the picture itself too; NuoCAD sends it padded already, which pads to the same square.

### HF Endpoint

Deploy an Inference Endpoint with a vLLM container that serves `baidu/Unlimited-SVG` with the model card's image
processor change (below):

1. In the Endpoints console, create an endpoint from `baidu/Unlimited-SVG` on an NVIDIA GPU with at least 24 GB (an
   L4 or A10G suffices for one request at a time).
2. As container, use a custom image built from this Dockerfile (pushed to a registry the console can pull from):

   ```dockerfile
   FROM vllm/vllm-openai:v0.33.0
   RUN python3 - <<'PY'
   import re, sysconfig
   from pathlib import Path
   path = Path(sysconfig.get_path("purelib")) / "vllm/transformers_utils/processors/deepseek_ocr.py"
   source = path.read_text()
   for name, value in {"BASE_SIZE": 2048, "IMAGE_SIZE": 2048, "CROP_MODE": False}.items():
       source, count = re.subn(rf"^{name} = .+$", f"{name} = {value}", source, flags=re.M)
       if count != 1:
           raise RuntimeError(f"Cannot configure {name}")
   path.write_text(source)
   PY
   ```

   with the arguments `--model /repository --served-model-name baidu/Unlimited-SVG --trust-remote-code
   --no-enable-prefix-caching --mm-processor-cache-gb 0 --limit-mm-per-prompt '{"image":1}' --max-model-len 32768
   --max-num-seqs 1 --port 80`, and port 80.
3. Set scale-to-zero as you like: a cold endpoint answers 503, which NuoCAD shows as "starting, try again in a few
   minutes".
4. In Preferences › Compute & MCP › Compute provider: HF Endpoint, the endpoint's URL, the model name (`baidu/Unlimited-SVG`, as served), and
   an HF token with access to the endpoint. Test Connection lists the models the server has and says when the name
   differs.

The request is the model card's `infer_vllm.py`: one user message with the picture as a `data:image/png;base64`
URL and the text `<image> SVG:`, temperature 0, `top_p` 1, `top_k` 0, `repetition_penalty` 1, `max_tokens` 30000,
streamed.

## The picture and the drawing

What the app does around the call (`src/compute/unlimitedSvg.ts`, `src/ui/vectorize.ts`):

- **Pad** as the model card does (Pillow `ImageOps.pad` to 2048 × 2048, grey 127, BICUBIC, transparency on white,
  EXIF orientation applied): the browser decodes the canvas's image with its orientation, draws it with a 2D canvas
  scaled into the square, the long side 2048, centred with Pillow's rounding (halves to even). The geometry is pure
  and tested (`padGeometry`).
- **Read the answer**: the first `<svg …>…</svg>`; repeated ids renamed (`id-2`, …) with references kept to the
  first. The model writes its drawing in a `viewBox="0 0 1024 1024"` square for the 2048 one (seen 2026-12-13), with a
  white background path over the whole square; NuoCAD reads the size from the root (`viewBox`, else `width` and
  `height`) and maps it back to the picture's pixels (undoing the pad's offset and scale).
- **Place on the canvas**: the picture's pixels go onto the canvas's quad (its world corners: centre, width, angle,
  flip, or an anchor sketch's frame), in the plane of the sketch the drawing goes into. A turned and scaled canvas,
  flipped or not, becomes Insert SVG's `at`, `scale` and `angle` with `align: center` and `size_from: viewbox`; a
  flipped one has its mirror written into the SVG. A sheared or stretched frame writes the whole map into the SVG
  instead (`align: origin`, scale 1, 25.4 dpi). An open sketch on another plane is refused.
- **Crop the padding**: the elements wholly on the padding, and filled shapes covering the whole picture (the
  background), start switched off in the Insert SVG filter; the person can switch them back.

The Insert SVG dialog then opens with the SVG, the new sketch on the canvas's plane (or the open sketch), the
placement and the filter; OK inserts it as a file would be.

## nuocad-bridge

### What it is and why

The browser cannot start programs, cannot reach a GPU, and cannot reliably call a server on the user's machine:
CORS needs the far side's consent, and Chrome's Local Network Access asks the person before a public page may call
`127.0.0.1` at all. `nuocad-bridge` is a small Node program on `127.0.0.1` that does those things for the app, after
the app has paired with it. It is the helper design.md plans for local MCP ("Local MCP in browser and Electron"), in
two roles on one port (8765, or the next free one when that is taken: "The port" below) behind the same checks: compute jobs, and the MCP relay through which a local agent works
in the NuoCAD tab that turned on Agent access (below, "MCP relay").

The package is `nuocad`, private and installed from its packed tarball (docs/library.md), not from a registry:
install it first, then run the command in that project with `npx --no-install`, so npx never fetches a public package
of the same name:

```
npm install <path-to>/nuocad-<version>.tgz
npx --no-install nuocad-bridge [--config <file>] [--port <n>] [--unpair] [--example-config] [--mcp-setup] [--version]
```

(`./node_modules/.bin/nuocad-bridge` is the same command.)

It prints its adapters, the web origins it allows, its MCP endpoint, a link to the MCP debug window and a pairing code. Ctrl+C (or SIGTERM, SIGHUP) cancels the jobs
running, stops the programs it started (only those, each with what it started in turn), and exits once they have
gone.

**The port** (2026-12-20, V9 of the agent-views plan, after upstream's `control/current.port`). Without `--port` the
bridge takes the config's port (8765), or when that is taken the next free one of the ten from there, and says so. It
writes the port it took to `bridge-current.port` beside its state file (the owner's alone, never a token) and removes
it at exit while it still names its port. `--port N` takes exactly N or fails. `--mcp-setup` prints the running
bridge's port from that file (its URL in a client's config holds until the bridge takes another). A bridge that crashed
leaves the file behind, so `nuocad-mcp` asks the port for `/v1/health` before it sends the client credential there. Preferences ›
Compute & MCP › MCP & Agent access, when the bridge's address does not answer, asks the same ten ports for `/v1/health` and offers the one that
answers as `nuocad-bridge` (Use It).

### Security model

- **Loopback only.** It listens on `127.0.0.1`, never another interface.
- **Host check.** A request whose `Host` is not `127.0.0.1:<port>` or `localhost:<port>` is refused (403) before
  anything else: a page under another name that resolves to 127.0.0.1 (DNS rebinding) gets nothing.
- **Origin check.** A request with an `Origin` outside `allowedOrigins` is refused (403), without
  `Access-Control-Allow-Origin`, so the page sees only a CORS failure: the bridge's terminal names the refused origin
  and says to add it to `allowedOrigins` (a refused Host is named there too). The default list is nuocad.com
  (`https://nuocad.com`, docs/deploy.md; not `www.nuocad.com`, which redirects there) and the app's dev and preview
  servers (`http://localhost:5173`, `http://127.0.0.1:5173`, ports 4173 too), so the live app reaches a bridge with
  no config file. Another host of the app is added in the config, whose `allowedOrigins` replaces the default list
  (list the defaults too to keep them). An allowed origin is not trusted: it only lets that site's pages, which for
  nuocad.com are the ones this repository builds and ships, ask the bridge at all. The Host check above, the pairing
  code below and the bearer token still hold for every request from it, so a page there gets nothing until the person
  types the code their terminal shows. A request with no `Origin` comes from a local program, not a web page; it still needs the token.
  Preflights are answered for allowed origins, with `Access-Control-Allow-Private-Network: true` for browsers that
  send the older Private Network Access preflight.
- **Pairing.** The bridge prints a code (8 characters, `XXXX-XXXX`, no 0/O or 1/I) valid for `pairingCodeMinutes`
  (5). Preferences › Compute & MCP (its Pairing row, under the Local bridge provider or under MCP & Agent access) sends it once to `POST /v1/pair` and keeps the bearer token it gets (32
  random bytes). A code works once; five wrong tries burn it; an expired or burnt code is replaced by a new one
  printed in the terminal. The bridge keeps only each token's SHA-256, in its state file
  (`~/.config/nuocad/bridge-tokens.json`, mode 0600) so a restart keeps the pairing; `--unpair` forgets them all.
  The state file is the source of truth: a running bridge reads it again when it changed, so `--unpair` revokes the
  tokens of a bridge that is running too, at its next request, and the bridge's next pairing does not bring them
  back. If `--unpair` cannot write the file it says so and exits 1: the pairings stay. With `"stateFile": null` the
  pairings live only in the running bridge, and stopping it forgets them.
- **Every job needs the token** (`/v1/jobs*` answer 401 without it). `/v1/health` answers without it but lists the
  adapters only with it.
- **Caps.** A job's request body is capped (`maxRequestBytes`, 48 MiB; 413), the pairing body at 4 KB; a program's
  stdout at `maxOutputBytes`; a job's run at `timeoutSeconds`. Results are kept `resultTtlMinutes` (15), at most 200
  jobs.
- **Secrets.** Keys for the far side (an API key for a remote vLLM) live in the bridge's config or its environment,
  never in the app. The app keeps its bridge token, like its HF token, only in the browser's storage under
  `nuocad.compute`: never in a design file, the log, a recorded session or a session track. The terminal shows no
  token and no job input.
- **Programs.** A subprocess adapter runs exactly the configured command, without a shell, in its own process group;
  the task reaches it as JSON on stdin, never as arguments.

### API

All JSON; errors are `{"error": {"code", "message"}}` with the codes listed under Providers.

| Request | Answer |
|---|---|
| `GET /v1/health` | `{ok, name: "nuocad-bridge", version, paired, adapters?: [{name, type, kinds, status, detail, queued, running}]}` |
| `POST /v1/pair` `{code}` | `{token}`, or 401 with why (no code was in force, expired, wrong) |
| `POST /v1/jobs` `{kind, input}` | 202 `{id, adapter, status}`; 400 `unsupported` when no adapter takes the kind; 413 |
| `GET /v1/jobs/:id` | `{id, kind, adapter, status, progress, result?, error?}` |
| `GET /v1/jobs/:id/events` | server-sent events: `status` (`{status: "queued", position}` or `{status: "running"}`), `progress` (`{phase, message, tokens?, fraction?}`), then `result` or `error`; a late reader gets the history first |
| `DELETE /v1/jobs/:id` | cancels: a queued job ends at once, a running one has its call aborted or its program killed |

`svg.vectorize`'s input is `{image_base64, temperature?, max_tokens?}` (the padded PNG) and its result `{svg, meta:
{model, tokens, takes}}`. The app reads events over `fetch` (an `EventSource` cannot send the token) and deletes its
job when the person cancels or the app gives up. A reader that disconnects leaves the job running.

### MCP relay

A local agent (Claude Code, Codex) works in the open NuoCAD tab through the bridge
(`docs/plans/2026-12-18-agent-views.md`, step V0; `src/bridge/relay.ts`). The tab runs NuoCAD's MCP tools on a runtime
session of its own; the bridge only forwards while a tab is linked (without one it answers from a design of its own,
"No tab" below). Its transport is the one GATE-LOCAL-BRIDGE chose
(`scripts/gates/local-bridge/README.md`): the tab holds an event stream open and posts its answers.

- **Turning it on.** Preferences › Compute & MCP › MCP & Agent access, with the tab paired (the same pairing as compute). The tab
  then links; Chrome asks once whether the site may reach devices on the local network. A status chip in the app bar
  says whether the link holds and names the call the agent is making. One tab holds the link; another tab says so
  and offers Take Over.
- **The agent's side.** `/mcp` speaks MCP over Streamable HTTP and needs the client credential: a random token made
  on the first start and kept beside the state file (`bridge-mcp-token`, mode 0600). `nuocad-bridge --mcp-setup`
  prints the commands that add the endpoint to Claude Code (`claude mcp add --transport http … --header
  "Authorization: Bearer …"`) and Codex (`codex mcp add … --bearer-token-env-var NUOCAD_MCP_TOKEN`). A request with
  an `Origin` is refused: `/mcp` is for local programs, not web pages.
- **No tab: the bridge's own design, and always the tools.** Without a linked tab, `tools/list` answers the list
  the last tab sent (kept as `bridge-mcp-tools.json`) with the tools of the package that it lacks, as an older
  tab's lacks those that came since, or the package's own before any tab linked. Codex does not follow
  `tools/list_changed`, and an error from `tools/list` loses the server for a client's session, so the list
  never fails. A call (and a resource read) works on a headless runtime of the bridge's own, one design that
  every session without a tab shares, loaded on the first such call: the view tools draw in software, `ui`, `user` and
  `file` answer `Unavailable` (no window, no design folder), and the first reply says the session works on the
  bridge's own design (2026-12-20, V10 of the agent-views plan). When a tab links, a session that changed
  nothing there moves to it; one that did stays on the bridge's design for the rest of the session, and says so
  once. A session that has reached the tab (a call or a resource read the tab answered) never goes back to the
  bridge's design: when the tab goes (a reload), its calls answer `Unavailable` until the tab is back. A client
  that sends `X-NuoCAD-Headless: no` with its `initialize` is the tab's from the start, so it never works on the
  bridge's design (`nuocad-mcp`'s auto mode sends it: it has a headless design of its own). A mutation is never
  queued for a tab that comes back. `GET /mcp/status` (the client credential, no `Origin`) answers `{name:
  "nuocad-bridge", linked, sessions}`, which `nuocad-mcp`'s auto mode asks.
- **The live 3D view** (2026-12-23, V11 of the agent-views plan). The bridge answers `ui://nuocad/viewer.html` itself,
  tab or none, so the app does not carry the page. Its `hello` to the tab names the pages it serves
  (`{tabId, pages: ["ui://nuocad/viewer.html"]}`); through a bridge that names none (v0.10.0 and every release before it)
  the tab lists no tool that shows one. The page and the tab may be of two releases, so a scene that an older page would
  misread takes a new address: the tab then offers the view only where the page that can read it is served. The page asks
  for the design once a second (`design_scene`; every five seconds after a quiet minute) in the agent's session. These
  calls are not the agent's: they do not move the session to a tab, take none of the notes above, are kept for no
  `pending`, and show neither in the debug window nor in the tab's status chip.
- **Timeouts.** A tool call the tab does not answer in 60 s (an hour for `batch`) answers the refusal `Running` and
  goes on: the relay keeps its reply for the session's `pending`, refuses the session's design changes `Busy` until it
  lands, and passes `cancel` (and a client's `notifications/cancelled`) to the tab, which removes a change still
  waiting its turn; `running` lists every outstanding call (2026-12-20, V7 of the agent-views plan). A resource read
  the tab does not answer in 60 s, or a tab that goes mid-request, answers `Unavailable` with
  `sideEffects: "unknown"`: the agent reads the state before calling again. A list (`tools/list`, `resources/list`,
  `resources/templates/list`) waits 5 s for the tab, then answers the kept list: a client's own timeout must not pass
  first.
- **Unpairing** (`nuocad-bridge --unpair`) reaches a tab already linked at the next request: the relay ends its link
  instead of sending the request, the agent gets `Unavailable` with `sideEffects: "none"`, and the tab, connecting
  again, is told to pair. A call the tab was running at that moment cannot post its answer (the token is refused) and
  answers `Unavailable` with its side effects unknown at the next request, which ends the link (until then it answers `Running` past its wait).
- **Sessions.** At most 64 agent sessions; the least recently used is closed past that (Claude Code never ends its
  own).
- **The MCP SDK** is an optional peer: a bridge without it runs compute jobs and says at start that MCP is off.

| Request (the tab's link, with the pairing token) | Answer |
|---|---|
| `GET /v1/tab/requests[?takeover=1]` | server-sent events: `hello` `{tabId, pages}` (`pages`: the app pages the bridge serves), then `request` `{id, method, params, session?}` (`session`: the agent's MCP session, so each keeps a camera of its own) for each forwarded MCP request (`tools/list`, `tools/call`, `resources/list`, `resources/templates/list`, `resources/read`); `refused` or `unlinked` `{reason}` when another tab holds or takes the link |
| `POST /v1/tab/answers` `{tabId, id, result, revision?: {before, after}}` or `{tabId, id, error: {code?, message}}` | `{ok: true}`; 409 when no such request waits for this tab; 413 past `maxRequestBytes` |
| `POST /v1/tab/events` `{tabId, changed: "revision" \| "commands" \| "selection" \| "user"}` | `{ok: true}`; 409 when this tab does not hold the link: an agent that subscribed to a resource is told it changed (the user's selection: `nuocad://selection`; what the user did: `nuocad://user/events`); a new command list tells every agent the tools changed |

`GET /v1/health` gains `mcp: {available, linked, sessions}` for a paired caller.

### MCP debug window

A page of the bridge's own at `/debug`, opened in a new browser tab (`docs/plans/2026-12-18-agent-views.md`, step V1;
`src/bridge/debug.ts`, the page `src/bridge/debugPage.ts`, the tap `src/bridge/tap.ts`). It shows what agents got,
not what the tab meant to send, and keeps working while the tab reloads or is closed:

- **Calls**: every tool call and resource read of every agent session (the live 3D view's own requests are left out),
  newest first, as it happens: the client, the tool and the command it ran, the intent, the revision before and after
  (the tab reports it beside its answer; the agent does not get it), the reply's size and time, refusals marked. A call
  opens to its arguments, the reply's text block, its `structuredContent` as a folded tree, its pictures, and the reply
  as the agent got it. Filters by session, tool, and command id or intent.
- **Agent canvases** (step V2): each agent session's latest picture with the camera it was taken from, and Look,
  which takes a picture from a camera of the window's own (a standard view or the user's viewport, with labels of the
  bodies, faces, edges or sketch entities if asked),
  moving neither the user's view nor an agent's camera. Looks are not in the call list or the transcript.
- **What an agent sees now**: the server instructions, the tool list with each tool's size in bytes and where the
  list comes from (the linked tab, the kept list, the package's own), and `get_state`, `get_history` and
  `list_commands` as an agent would get them. The list leaves out `design_scene`, the live 3D view's own tool, which a
  client keeps from its model. It refreshes when the design or the link changes.
- **Export**: the calls of one session, or all, as a JSON transcript with the pictures, for a bug report, or as a
  calls file for `tests/sessions/` (its changes as calls, its reads and pictures as reads with `expect` from the
  replies, step ids as `$<n>`), which `bun scripts/project.ts record` turns into a regression test.

The tap keeps the last 500 calls in memory, their pictures within 64 MB (the oldest go first), and nothing on disk.

**Access.** A debug link carries a one-time code in its fragment (never sent in a request or a Referer); the page
trades it for a debug token, which reads the tap and the agent view and takes looks, and does nothing else. The bridge prints a link
at start and a fresh one each time the printed one is used; Preferences › Compute & MCP › MCP & Agent access › Open MCP Debug
Window asks the bridge for one (good for a minute) and opens it. Debug tokens live as long as the bridge: after a
restart the page says to open it again. Only the bridge's own origin may call `/debug/*` (403 otherwise); the page
runs under `Content-Security-Policy: default-src 'none'; script-src 'self'; …` and writes agent data as text only.

| Request | Answer |
|---|---|
| `GET /debug`, `/debug/page.js`, `/debug/page.css` | the page |
| `POST /debug/session` `{code}` | `{token}`, the debug token; 401 for a code used already or expired |
| `POST /v1/debug/link` (the pairing token) | `{url}`: `http://127.0.0.1:<port>/debug#code=…`, good once within a minute |
| `GET /debug/events` (the debug token, as every row below) | server-sent events: `hello` `{version, relay: {available, linked, sessions, problem?}, sessions, calls}` (the calls kept, as summaries), then `call` (a summary, when a call starts and when it ends), `session` (opened, named by its client, closed), `status` `{linked, sessions}`, `changed` `{what}` |
| `GET /debug/calls/<seq>` | the call: arguments, reply (pictures by index), error, revision, time |
| `GET /debug/calls/<seq>/pictures/<i>` | a picture's bytes, under its image type; 404 once dropped past the 64 MB cap |
| `POST /debug/look` `{view?, camera?, source?, width?, height?, labels?, grid?, axes?}` | `{at, result}`: `screenshot`'s reply from the window's own camera; other keys are dropped; 503 without the relay |
| `GET /debug/agent-view` | `{available: true, at, linked, instructions, tools: {from, list}, reads: {get_state, get_history, list_commands}}`, each read `{result}` or `{unavailable}`; `{available: false, problem}` without the relay |
| `GET /debug/transcript[?session=<id>]` | the JSON transcript, as a download |
| `GET /debug/calls-file[?session=<id>]` | the calls as a calls file for `tests/sessions/`, as a download |

### Config

`--config <file>`, else `~/.config/nuocad/bridge.json` (`$XDG_CONFIG_HOME/nuocad/bridge.json`). Without a file the
bridge has one adapter, `unlimited-svg`, forwarding to `http://127.0.0.1:10000/v1` (the README's `vllm serve`).
`nuocad-bridge --example-config` prints:

```json
{
  "port": 8765,
  "allowedOrigins": ["https://nuocad.com", "http://localhost:5173", "http://127.0.0.1:5173", "http://localhost:4173", "http://127.0.0.1:4173", "https://nuocad.example"],
  "resultTtlMinutes": 15,
  "adapters": {
    "unlimited-svg": { "type": "openai-chat", "kinds": ["svg.vectorize"], "baseUrl": "http://127.0.0.1:10000/v1", "model": "Unlimited-SVG", "timeoutSeconds": 1800 },
    "aero": { "type": "subprocess", "kinds": ["aero.*"], "command": ["python3", "aero_runner.py"], "cwd": ".", "timeoutSeconds": 600, "maxOutputBytes": 67108864 }
  }
}
```

| Key | Default | Meaning |
|---|---|---|
| `port` | 8765 | the port on 127.0.0.1; when it is taken, the next free one of the ten from there (without `--port`; "The port" above) |
| `allowedOrigins` | `https://nuocad.com` and the dev and preview origins | web origins that may call it (scheme, host, port); a list given replaces the default one (`https://nuocad.example` above stands for another host of the app) |
| `resultTtlMinutes` | 15 | how long a finished job stays fetchable |
| `maxRequestBytes` | 50331648 | the largest job request |
| `pairingCodeMinutes` | 5 | how long a pairing code lasts |
| `stateFile` | `~/.config/nuocad/bridge-tokens.json` | where token hashes are kept; `null`: in memory only |
| `adapters` | `unlimited-svg` as above | name → adapter |

An adapter has `type`, `kinds` (task kinds: `svg.vectorize`, a prefix `aero.*`, or `*`; the first adapter that takes
a kind runs it), `timeoutSeconds` and `concurrency` (1: one job at a time; each adapter has its own queue).
`openai-chat` adds `baseUrl`, `model` and `apiKey` (or `apiKeyEnv`, the name of an environment variable);
`subprocess` adds `command` (a list), `cwd` (relative to the config file), `env` and `maxOutputBytes`. A config with
mistakes is refused with all of them listed.

### A local vLLM (the model card's setup)

On a Linux machine with an NVIDIA GPU, as the model's README says:

```bash
uv venv .venv-svg-vllm --python 3.12
uv pip install --python .venv-svg-vllm/bin/python \
  vllm==0.33.0 torch==2.14.0 nvidia-cudnn-cu13==9.24.0.43 openai==3.60.0 pillow==13.0.0

# The image processor at 2048 x 2048 without tiling.
.venv-svg-vllm/bin/python - <<'PY'
import re
import sysconfig
from pathlib import Path

path = Path(sysconfig.get_path("purelib")) / "vllm/transformers_utils/processors/deepseek_ocr.py"
source = path.read_text()
for name, value in {"BASE_SIZE": 2048, "IMAGE_SIZE": 2048, "CROP_MODE": False}.items():
    source, count = re.subn(rf"^{name} = .+$", f"{name} = {value}", source, flags=re.M)
    if count != 1:
        raise RuntimeError(f"Cannot configure {name}")
temporary = path.with_suffix(".py.tmp")
temporary.write_text(source)
temporary.replace(path)
PY

VLLM_CUDNN_LIB="$PWD/.venv-svg-vllm/lib/python3.12/site-packages/nvidia/cudnn/lib"
LD_LIBRARY_PATH="$VLLM_CUDNN_LIB${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" \
  CUDA_VISIBLE_DEVICES=0 VLLM_USE_V2_MODEL_RUNNER=0 TRITON_ALLOW_NON_CONSTEXPR_GLOBALS=1 \
  .venv-svg-vllm/bin/vllm serve baidu/Unlimited-SVG \
  --served-model-name Unlimited-SVG --trust-remote-code \
  --no-enable-prefix-caching --mm-processor-cache-gb 0 \
  --limit-mm-per-prompt '{"image":1}' --max-model-len 32768 --max-num-seqs 1 \
  --gpu-memory-utilization 0.8 \
  --compilation-config '{"cudagraph_mode":"FULL_DECODE_ONLY","cudagraph_capture_sizes":[1,2,4,8]}' \
  --host 127.0.0.1 --port 10000
```

Then `npx --no-install nuocad-bridge` in the project where the `nuocad` tarball is installed (above; its default
adapter calls that server), pair in Preferences › Compute & MCP › Compute provider › Local bridge, and Test Connection: it answers with the
adapter's state (`ready`, `serves Unlimited-SVG`). The vLLM server may run on another machine: point `baseUrl` at it
(with `apiKey` if it has `--api-key`); the bridge still runs beside the browser.

### Writing a subprocess adapter

A program the bridge runs per job. It reads one JSON line on stdin, `{"kind": "...", "input": {...}}`, then stdin
closes. It writes JSON lines on stdout:

- `{"type": "progress", "message": "...", "fraction": 0.4}`, any number (`fraction` from 0 to 1, optional);
- `{"type": "result", "output": {...}}` once, then exits 0;
- or `{"type": "error", "message": "...", "code": "..."}` (a code from the list under Providers; else `server`).

Other stdout lines are ignored (a library printing); stderr is kept and its last lines are shown if the program
exits without a result. The program is killed (its whole process group: SIGTERM, then SIGKILL after a few seconds;
on Windows its process tree, by `taskkill`)
when the job is cancelled, runs past `timeoutSeconds`, writes past `maxOutputBytes`, or the bridge stops.

The shape of an AeroSandbox runner (`aero_runner.py`, with `"command": ["python3", "aero_runner.py"]`):

```python
import json
import sys


def say(**message):
    print(json.dumps(message), flush=True)


def main():
    task = json.loads(sys.stdin.readline())
    kind, given = task["kind"], task["input"]
    if kind != "aero.polar":
        say(type="error", code="unsupported", message=f"this runner does not do {kind}")
        return
    import aerosandbox as asb  # imported late: a wrong kind answers at once

    airfoil = asb.Airfoil(given.get("airfoil", "naca2412"))
    alphas = given.get("alpha", [0, 2, 4, 6, 8])
    rows = []
    for i, alpha in enumerate(alphas):
        aero = airfoil.get_aero_from_neuralfoil(alpha=alpha, Re=given.get("re", 1e6))
        rows.append({"alpha": alpha, "cl": float(aero["CL"][0]), "cd": float(aero["CD"][0])})
        say(type="progress", message=f"alpha {alpha}", fraction=(i + 1) / len(alphas))
    say(type="result", output={"polar": rows})


if __name__ == "__main__":
    try:
        main()
    except Exception as e:  # the bridge shows the message
        say(type="error", message=str(e))
        sys.exit(1)
```

The app's side of such a kind is a `ComputeTask` of kind `aero.<name>` (the type leaves the slot open): cloud
providers refuse it (`unsupported`), the bridge runs it. A result that changes the design goes into the log as data,
so a replay never runs the solver again.

## Electron

For full desktop setup, packaging, signing, and IPC details, see the
[desktop tutorial](desktop/tutorial.md), [how-to guides](desktop/howto.md),
[reference](desktop/reference.md), and [architecture explanation](desktop/explanation.md).

The desktop edition (`docs/plans/2026-12-20-electron-edition.md`, step EL3; `src/electron/compute.ts`) runs the same
`ComputeHost` in its main process: `src/compute/` uses no DOM and no Bun globals, and takes `fetch` as a parameter
(`createComputeHost(config, {fetch})`, here Electron's `net.fetch`). The renderer calls it over the narrow preload
IPC design.md describes (`window.nuocadDesktop.compute`: `run(job, task, onProgress, provider?)`, `cancel(job)`, `check()`,
`configure(fields)`, `setToken(token)` and `tokenState()`; the IPC sender, the app's main frame, and every payload are checked in the main process). The
main process holds the tokens, which the renderer then never sees:

- **The HF token** is typed once in Preferences › Compute & MCP › Compute provider and handed to the main process, which keeps it encrypted by
  the system's keychain (`safeStorage`) in `compute-token.json` in the app's user data, or, where the system has no
  keychain, in that file readable by the user's account only (mode 0600). On Linux, Chromium's `basic_text` fallback
  (no secret service running) counts as no keychain: its key is built into Chromium. The page holds no copy; one an earlier
  browser-side setting left in the page's storage moves there once at start (kept for the address set then) and
  leaves the page's storage, and Keep or Forget Token replaces it. The main process sends the token only to Hugging
  Face's own hosts (`huggingface.co`), the default Space, or the one address it was kept for (the endpoint or Space set
  when Keep was asked), over https or to this computer: a Space or an Inference Endpoint runs its maker's code, and
  the page sets the address. An address that does not parse gets no token; to send it to another, Forget Token and
  keep it again with that address set.
- **This computer** replaces the Local bridge provider: the main process runs the adapters of nuocad-bridge's config
  file (above, "Config"; without a file, the README's local `vllm serve`) with the bridge's own code
  (`src/bridge/adapters.ts`), so there is no port, no pairing and no CORS. The file is read at each job, and a job
  waits its turn while its adapter runs its `concurrency` jobs already. A program started there is stopped with
  everything it started (its process group; on Windows its process tree, by `taskkill`) when its job is cancelled or
  runs past `timeoutSeconds`, and when the app quits, which waits until they have gone.
- **The page's policy** allows HTTPS requests to the [storage services](desktop/reference.md#storage-hosts)
  listed in `STORAGE_HOSTS` (`src/electron/appFiles.ts`). It allows no local ports. Agents reach the window
  over IPC from the main process's own MCP listener (`src/electron/agentServer.ts`).
- **Agents** (EL6): the main process serves the MCP relay itself (above, "MCP relay": `/mcp`, `/mcp/status`, `/debug`,
  the Host check and the client credential), on the port Preferences › Compute & MCP › MCP & Agent access names (8765 by default),
  and its window answers over IPC as a linked tab does. No pairing and no `/v1/tab/` or `/v1/jobs` routes;
  `/v1/health` answers `nuocad-desktop`. It keeps its client credential and port file where nuocad-bridge does
  (`bridge-mcp-token`, `bridge-current.port`), so an agent set up for one reaches the other; only one can listen on a
  port, and the app names the program that holds its port and offers the next free one. When its listener stops it
  removes its own port from the port file and writes no other there: a bridge running beside it is named again only
  when that bridge writes the file itself (at its start). Copy Setup Commands copies
  what `--mcp-setup` prints. With no window linked a call answers Unavailable: the app has no headless design.
