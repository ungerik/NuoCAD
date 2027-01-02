# Connect an AI Agent to NuoCAD over MCP

Connect Claude Code, Codex, Antigravity, or any Model Context Protocol (MCP) client to NuoCAD so an AI agent can sketch, extrude, fillet, drill, measure, and inspect parts in your design — while every change lands in the same undoable parametric history you edit by hand.

By the end of this tutorial you will have a working AI agent connected to NuoCAD, build a mounting plate from a single prompt, and verify its dimensions and clearances.

<!-- edition:web -->
> [!NOTE]
> **Running in the Web app (`{{origin}}`)** — Browsers cannot listen for local MCP connections directly. To let an agent work live inside this tab, you run the small local helper `nuocad-bridge` on `127.0.0.1` and pair it once with NuoCAD. If you only want headless file-based CAD without linking to a browser tab, you can skip the bridge and use the `nuocad-mcp` plugin alone.
<!-- /edition -->

<!-- edition:electron -->
> [!NOTE]
> **Running in the Electron desktop app** — {{appName}} hosts the local MCP listener directly inside its main process on `127.0.0.1`. No separate `nuocad-bridge` installation, browser pairing code, or Chrome Local Network Access prompt is required.
<!-- /edition -->

## What you'll need

- An MCP-compatible AI coding agent: **Claude Code**, **Codex**, **Antigravity**, or any client supporting MCP over Streamable HTTP or stdio.
<!-- edition:web -->
- **Node.js 20 or newer** (with `npm`) and a local terminal on this computer to run `nuocad-bridge` (for live editing in this browser tab) or the `nuocad-mcp` plugin.
<!-- /edition -->
<!-- edition:electron -->
- {{appName}} open with a design window (the built-in MCP listener forwards requests straight to your active window).
- *(Optional)* **Node.js 20 or newer** if you also want to install the NuoCAD plugin (`design-part` and `verify-design` skills).
<!-- /edition -->

<!-- edition:web -->
## Step 1: Start `nuocad-bridge` on your computer

Install the NuoCAD release tarball into a folder on your machine, together with the MCP SDK the bridge's agent relay needs (an optional dependency npm leaves out on its own: without it the bridge still pairs and runs compute jobs, but answers every MCP request with an error), and start the local bridge. Using `npx --no-install` ensures npm runs the local package you installed and never fetches an unrelated package from the public registry.

```sh
mkdir -p ~/nuocad-bridge && cd ~/nuocad-bridge
npm install https://github.com/ungerik/NuoCAD/releases/download/v{{version}}/nuocad-{{version}}.tgz '@modelcontextprotocol/sdk@^1.32.0'
npx --no-install nuocad-bridge
```

When the bridge starts, it binds to `127.0.0.1:8765` (or the next free port in `8765`–`8774` if `8765` is busy) and prints three things in your terminal:

1. Its **MCP endpoint** (`{{mcpUrl}}`).
2. A one-time **pairing code** (such as `ABCD-EFGH`, valid for 5 minutes).
3. A one-time link to the **MCP Debug Window**.

> [!TIP]
> **Using a custom web origin?** `nuocad-bridge` allows `https://nuocad.com` and local dev servers (`localhost:5173`, `localhost:4173`) by default. If you host NuoCAD at another origin (`{{origin}}`), set `allowedOrigins` in `~/.config/nuocad/bridge.json` (run `npx --no-install nuocad-bridge --example-config` for the format). Note that setting `allowedOrigins` **replaces** the default list, so keep `https://nuocad.com` and your dev origins in the array if you still want them.

## Step 2: Pair and enable MCP in this tab

1. Open **Preferences** (`Ctrl+,` or the gear icon in the top-right bar) and select **Services › Compute & MCP**.
2. Under **MCP & Agent access**, check **Let a local agent work in this tab (MCP)**.
3. Verify **Bridge address** matches the bridge's address (currently `{{bridgeUrl}}`).
4. Enter the `XXXX-XXXX` pairing code printed in your terminal and click **Pair** (or press `Enter`).
5. If Chrome asks whether this site may connect to devices on your local network (**Local Network Access**), click **Allow** — the bridge listens on `127.0.0.1` on your machine only.

Once paired, the status line turns to **Linked** and an **Agent** chip appears in the top app bar showing when an agent is connected and what command it is running.

> [!TIP]
> **One tab at a time.** Only one NuoCAD tab holds the live bridge link at once. If another tab holds it, click **Take Over** in **Preferences › Compute & MCP** to move the link to this tab.
<!-- /edition -->

<!-- edition:electron -->
## Step 1: Turn on the built-in MCP listener

In {{appName}} Desktop, the MCP Streamable HTTP listener runs directly inside Electron's main process and talks to the open CAD window over preload IPC:

1. Open **Preferences** (`Ctrl+,` / `Cmd+,` or the gear icon in the top-right bar) and select **Services › Compute & MCP**.
2. Under **MCP & Agent access**, check **Let a local agent work in this window (MCP)**.
3. Confirm the status lines show the listener is active on `{{mcpUrl}}` (loopback `127.0.0.1` only — never exposed on your network) and linked to this window.

You can verify the listener from any terminal:

```sh
curl -s {{healthUrlShell}}
# {"ok":true,"name":"nuocad-desktop","version":"{{version}}"}
```

> [!TIP]
> **Port already in use?** If `nuocad-bridge` or another instance already holds the configured port, Preferences names the holder and offers a **Use Port `<N>`** button to switch cleanly to the next free port.
<!-- /edition -->

<!-- edition:web -->
## Step 3: Connect your AI agent

You can connect your agent in two ways:

1. **Direct HTTP to `nuocad-bridge`** (recommended for live work in this tab): run `npx --no-install nuocad-bridge --mcp-setup` to print ready-to-run commands with your local bearer token already filled in.
2. **Official NuoCAD Plugin** (adds the `nuocad-mcp` stdio server *plus* the `design-part` and `verify-design` engineering skills): when started with no file, `nuocad-mcp` automatically detects your running `nuocad-bridge` and routes calls straight into this tab (as long as no design change or `file` call has run on its own design yet).
<!-- /edition -->

<!-- edition:electron -->
## Step 2: Connect your AI agent

You can connect your agent in two ways:

1. **Copy Setup Commands (fastest):** In **Preferences › Compute & MCP**, click **Copy Setup Commands**. {{appName}} copies ready-to-run `claude mcp add` and `codex mcp add` commands (with your local bearer token from `~/.config/nuocad/bridge-mcp-token` already filled in) to your clipboard and shows a redacted preview.
2. **Official NuoCAD Plugin:** Adds the `design-part` and `verify-design` engineering skills alongside `nuocad-mcp`, which automatically discovers {{appName}}'s running listener via `~/.config/nuocad/bridge-current.port` and `~/.config/nuocad/bridge-mcp-token` (as long as no design change or `file` call has run on its own design yet).
<!-- /edition -->

<!-- tabs -->
<!-- tab:Claude Code -->
<!-- edition:web -->
**Option A — Connect directly to this browser tab (live Streamable HTTP):**

Run this command in your terminal to print your exact `claude mcp add` command with its generated bearer token, then paste and run the output:

```sh
npx --no-install nuocad-bridge --mcp-setup
```

It outputs a command of the form:

```sh
claude mcp add --transport http nuocad {{mcpUrlShell}} \
  --header "Authorization: Bearer <your-bridge-mcp-token>"
```
<!-- /edition -->
<!-- edition:electron -->
**Option A — Connect to {{appName}}'s built-in HTTP MCP listener:**

Click **Copy Setup Commands** in **Preferences › Compute & MCP** and run the copied Claude Code command, which has the form:

```sh
claude mcp add --transport http nuocad {{mcpUrlShell}} \
  --header "Authorization: Bearer <your-mcp-token>"
```
<!-- /edition -->

**Option B — Install the NuoCAD Plugin (auto-connects + adds `design-part` and `verify-design` skills):**

```sh
claude plugin marketplace add ungerik/NuoCAD
claude plugin install nuocad@nuocad
```

Start a new Claude Code session afterwards. The skills appear as `nuocad:design-part` and `nuocad:verify-design`.
<!-- /tab -->

<!-- tab:Codex -->
<!-- edition:web -->
**Option A — Connect directly to this browser tab (live Streamable HTTP):**

Run `npx --no-install nuocad-bridge --mcp-setup` to print your token, then export it where Codex runs and register the server:

```sh
export NUOCAD_MCP_TOKEN=<your-bridge-mcp-token>
codex mcp add nuocad --url {{mcpUrlShell}} --bearer-token-env-var NUOCAD_MCP_TOKEN
```
<!-- /edition -->
<!-- edition:electron -->
**Option A — Connect to {{appName}}'s built-in HTTP MCP listener:**

Click **Copy Setup Commands** in **Preferences › Compute & MCP** and run the copied Codex commands:

```sh
export NUOCAD_MCP_TOKEN=<your-mcp-token>
codex mcp add nuocad --url {{mcpUrlShell}} --bearer-token-env-var NUOCAD_MCP_TOKEN
```
<!-- /edition -->

**Option B — Install the NuoCAD Plugin (auto-connects + adds `design-part` and `verify-design` skills):**

```sh
codex plugin marketplace add ungerik/NuoCAD
codex plugin add nuocad@nuocad
```

Start a new Codex session afterwards. The skills appear as `$design-part` and `$verify-design`.
<!-- /tab -->

<!-- tab:Antigravity -->
**Install the NuoCAD Plugin from a checkout:**

```sh
git clone https://github.com/ungerik/NuoCAD
agy plugin install ./NuoCAD/plugins/nuocad
```

Or add the local Streamable HTTP MCP server (`{{mcpUrl}}`) with header `Authorization: Bearer <your-token>` (read from `~/.config/nuocad/bridge-mcp-token`) in your Antigravity MCP configuration.

Start a new session afterwards to use the `nuocad:design-part` and `nuocad:verify-design` skills.
<!-- /tab -->

<!-- tab:Any MCP Client -->
Point any Streamable HTTP MCP client at:

```json
{
  "mcpServers": {
    "nuocad": {
      "url": "{{mcpUrl}}",
      "headers": {
        "Authorization": "Bearer <your-mcp-token>"
      }
    }
  }
}
```

Or run the standalone stdio server directly against a local `.nuocad` file (no open window needed), pointing at the installed `nuocad-mcp` binary:

```json
{
  "mcpServers": {
    "nuocad": {
      "command": "/path/to/nuocad-bridge/node_modules/.bin/nuocad-mcp",
      "args": ["design.nuocad"]
    }
  }
}
```
<!-- /tab -->
<!-- /tabs -->

<!-- edition:web -->
## Step 4: Run your first prompt
<!-- /edition -->
<!-- edition:electron -->
## Step 3: Run your first prompt
<!-- /edition -->

Open a new session in your AI agent and try this prompt:

> Model a 60 × 40 × 5 mm mounting plate with four 3.4 mm through-holes 5 mm from each corner, add 2 mm edge fillets on the vertical corners, check the volume, and show it from an isometric view.

Watch what happens in NuoCAD:

1. The agent calls `list_commands` / `describe_command` to discover exact command schemas.
2. It creates a constrained sketch on `XY`, extrudes the 5 mm plate, drills the four holes, and fillets the edges through `execute` / `batch`.
3. Every feature appears live in your **Browser**, **Timeline**, and **3D Viewport** — and pressing **Undo (`Ctrl+Z`)** undoes an agent's step just like your own.
4. The agent calls `screenshot` from its own independent camera (without hijacking your orbit camera!) and verifies exact dimensions with `read` (`inspect.measure`).

## What the agent can see and do

NuoCAD exposes a compact, strongly typed set of MCP tools built over the same command registry as the UI:

| Tool | Purpose |
|---|---|
| `list_commands`, `describe_command` | Discover available CAD commands and their exact JSON schemas on demand, or emit TypeScript declarations (`as: "typescript"`). |
| `get_state`, `get_history`, `get_operation` | Inspect bodies, sketches, features, parameters, requirements, the append-only design log, and whether a retried `operationId` landed. |
| `read` | Run read-only inspections: document state, trial edits and timeline checks (`document.inspect`, `document.revision`, `edit.try`, `timeline.inspect`, `timeline.export_script`, `timeline.dependents`, `timeline.compute_all`, `timeline.roll_to`, `timeline.results`, `timeline.compare_saved`), browser and view queries (`browser.find`, `browser.show_hidden_at`, `view.navigate`, `view.normal_to`, `view.list`, `view.status_details`), exact faces, edges, threads and meshes (`model.faces`, `model.edges`, `model.select`, `model.threads`, `model.body_features`, `model.mesh`, `solid.loft.handles`), measurements (`inspect.measure`), mass and centre of mass (`inspect.center_of_mass`, `material.list`), clearances, interference, wall thickness, minimum radius, continuity, curvature, draft, accessibility, surface types, overhang, coloured components, control nets, curvature combs, holes, hole stacks, tolerance stacks, free occurrences and sweep clearance (`inspect.*`, `document.certify_geometry`), sketch chains, loose ends, links, constrainer, section deviation and copy fragments (`sketch.chain`, `sketch.loose_ends`, `sketch.references`, `sketch.constrainer`, `sketch.section_deviation`, `sketch.copy`), Section Analyses (`inspect.section.list`, `inspect.section.measure`), linked components, positions and copies (`component.links`, `component.copies`, `component.positions`, `inspect.where_used`, `joint.list`), BOM, export verification (`file.verify_export`), and `selection.get`. |
| `execute`, `batch` | Run one or more parametric mutations (`sketch.*`, `solid.*`, `surface.*`, `face.delete`, `body.repair`, `body.rename`, `parameters.*`, `component.*`, `occurrence.*`, `joint.*`, `browser.reparent`, `timeline.edit`, `timeline.paste`, `timeline.rename`, `timeline.delete`, `timeline.move_to_group`, `timeline.suppress`, `timeline.reorder_many`, `view.frame`, `view.save`, `view.delete`, `edit.checkpoint`, `edit.restore_checkpoint`, `document.units`, `material.*`, `requirement.*`) with `intent` and `expected_revision`, or cut the view open to see inside (`inspect.section`, which leaves the bodies whole). |
| `amend`, `retract`, `resolve` | Edit earlier steps parametrically, delete steps, or resolve downstream reference conflicts explicitly. |
| `screenshot`, `view` | Render pictures from the agent's own camera with optional face/edge/body/sketch labels, visual styles (`style`: wireframe, hidden edges, etc.), reference geometry (`reference`), `show_all`, analysis colouring (`analysis` / `paint`, with `legend`), bodies isolated (with `rest`), hidden or see-through, or the model cut open (`section`), in that one picture; inspect the user's viewport, pick entities, set the selection by item or rule (`select.*`), or highlight geometry for you. |
| `user` | Ask you in the app: `user.ask` opens a card where you pick a face, an edge or a body, or drag a value, and the agent goes on with your answer. `user.events` tells it what you selected and changed. The desktop app and the plugin of version 0.12.0 and older do not offer it. |
| `show_design` | Open a live 3D view of the design in the chat, in clients that show MCP Apps: it follows every change, shows what the agent highlights, and a click on a face, an edge or a corner tells the agent which one you mean. Other clients get a few lines of text. An older `nuocad-bridge` does not offer it. |
| `file` | In the live app: updates linked STEP files and linked designs (`component.update_links`) and lists, opens or discards designs a crash left unsaved (`doc.recovery_list`, `doc.recover`, `doc.recovery_discard`). In standalone headless `nuocad-mcp`: also opens/saves `.nuocad` files (`doc.open`, `file.save`, `file.revert_saved`), converts solidcraft designs (`.sc`) it opens, relinks linked files (`component.relink`), writes STEP/STL/3MF/OBJ/GLB/DXF exports (including `file.export_face_dxf`) and self-contained design packages (`file.package`) to disk with export evidence, and reads/writes linked design files for `component.insert_design`, `component.extract`, `component.edit_in_place`, `component.paste_from_design`, `component.replace_with_link` and `file.verify_export`. In both: makes a link that holds the design (`doc.link`) and opens one (`doc.open_link`). |
| `ui` | Optional UI automation (`ui.click`, `ui.drag`, `ui.key`, `ui.text`, `ui.intent`) for testing — enabled automatically in development mode (`bun run dev`), otherwise off unless you enable **Let the agent use the mouse and keyboard** in Preferences. |
| `pending`, `cancel`, `running` | Track or cancel queued long-running calls (`cancel` removes queued calls; an already-running call cannot be stopped yet; `nuocad-mcp` headless auto mode reports nothing pending). |

> [!TIP]
> **You stay in control of the camera.** An agent always renders `screenshot` from its own private camera. It only animates *your* viewport when you allow **Let the agent move my view to show its work** (and never while you are orbiting), and the top bar's **Agent** chip announces why it moved.

## Working with linked designs

Through standalone `nuocad-mcp`, an agent can assemble a design from separate `.nuocad` part files, drive their parameters, pull in updates, extract a component into its own file, break a link, or package everything into one file to share. All paths stay inside the server's root folder.

### 1. Insert a linked design and set its parameters

Call `execute` with `component.insert_design`. The server reads the file, attaches it as a design asset, and builds it with the parameter values you pass (numbers or expressions over the host design's parameters):

```json
{
  "id": "component.insert_design",
  "params": { "path": "bar.nuocad", "name": "Bar", "parameters": { "length": "span * 2" } },
  "intent": "Link the bar part and drive its length",
  "expected_revision": 3
}
```

To change those parameter values later without re-reading the file from disk, call `execute` with `component.set_link_parameters` (for example `{"component": "Bar", "parameters": {"length": "50 mm"}}`, or `merge: true` to edit one parameter).

### 2. Check whether a linked file changed

Call `read` with `component.links`. For a linked design, NuoCAD compares its history's content hash rather than raw zip bytes, so re-saving `bar.nuocad` unchanged keeps `changed: false`:

```json
{
  "links": [
    {
      "component": "...",
      "name": "Bar",
      "file": "/path/to/bar.nuocad",
      "relative": "bar.nuocad",
      "importer": { "format": "nuocad" },
      "found": true,
      "changed": true
    }
  ]
}
```

### 3. Bring changes in or relink

Call `file` with `component.update_links` (`{}` for every link, or `{"component": "Bar"}` for one). The reply lists `updated`, `unchanged`, `failed`, and a `report` of kept, new and gone bodies:

```json
{
  "updated": [{ "component": "...", "name": "Bar" }],
  "unchanged": [],
  "failed": [],
  "report": [{ "bodies": { "kept": ["Bar"], "new": ["Two"], "gone": [] } }]
}
```

If the file moved, point the link at its new location with `file` (`component.relink` with `{"component": "Bar", "path": "moved.nuocad"}`).

### 4. Extract a component to a file of its own

Call `execute` with `component.extract` (by itself, not inside `batch`):

```json
{
  "id": "component.extract",
  "params": { "component": "Arm", "path": "arm.nuocad" },
  "intent": "Extract Arm into its own file",
  "expected_revision": 7
}
```

Through `nuocad-mcp` this writes `arm.nuocad` (refusing to overwrite an existing file without `overwrite: true`) and links the component to it, returning `component`, `bodies`, `notices` and any matching `copies` you can replace with `component.replace_with_link`. You can also pass `components` (a list, or `"all"`) and an optional `folder` to extract several or all top-level components at once (all files are written or none). In the open app, where no file is written to disk, the extracted design stays inside the open design as an asset and `notices` says so.

### 5. Break a link or package into one file

Call `execute` with `component.break_link` (`{"component": "Bar"}`) to copy the linked design's history, parameters and nested links into this design as ordinary steps (`history: true`), keeping any moves, colours, mass overrides or deletions made here.

To send a self-contained copy without changing the open design, call `file` with `file.package` (`{"path": "pack.nuocad"}`, or `keep_history: false` for finished bodies only). The server writes `pack.nuocad` (refusing to overwrite the open design or any file it links), strips folder paths from linked-file records, and replies with `bytes`, `brought_in` and `not_included`:

```json
{
  "path": "pack.nuocad",
  "bytes": 12345,
  "brought_in": [{ "component": "...", "name": "Bar" }],
  "not_included": []
}
```

## Let the agent ask you

Some choices are yours: which face, how thick. Ask the agent to leave them to you, for example:

> Round the edges I pick, and let me set the plate's thickness between 3 and 12 mm.

A card with the question opens over the model. Select the geometry, or drag the slider and watch the design follow, add a note if you like, and press **Done**. The agent gets what you picked and set, and goes on. **Decline** tells it no. A value you set is one step to undo.

### Events: the agent reacts to what you do

An agent can also follow along without a question ("whenever I change the width, check that the volume stays below 20 cm³"). `nuocad-mcp` offers this through the [MCP Events extension](https://modelcontextprotocol.io/extensions/events/overview), so the client has to support it.

This needs a `nuocad-mcp` newer than 0.12.0 (not released yet). The Claude Code and Codex plugin still installs 0.12.0, and the desktop app alone does not install `nuocad-mcp`. Install the `nuocad` package (from a checkout or the next release) and add it by its full path under a second name such as `nuocad-events`, because `npx nuocad-mcp` fails outside the folder it is installed in and `nuocad` may already be taken by the plugin:

```sh
claude mcp add nuocad-events -- /path/to/nuocad-bridge/node_modules/.bin/nuocad-mcp
CLAUDE_CODE_EXPERIMENTAL_MCP_EVENTS=1 claude
```

In [Claude Code](https://code.claude.com/docs/en/mcp), MCP events are experimental and require version 2.1.345 or later, a Pro, Max or Ultra plan, a local interactive terminal session, a model that supports auto mode, Code Mode off, no gateway, and a permission mode other than `bypassPermissions` or `dontAsk`. Claude asks before it subscribes, and `/tasks` lists and stops subscriptions. After 20 responses without a message from you, Claude stops responding to events until you write again.

Events arrive only while a NuoCAD tab or desktop window is linked (a session that already changed a design of its own, or started with a design file or `--headless`, cannot subscribe). Other clients, and any client connected over the HTTP address, use the `user` tool instead: `user.events` can wait for the next thing you do.

## Inspecting calls with the MCP Debug Window

<!-- edition:web -->
When paired with `nuocad-bridge`, click **Open MCP Debug Window** in **Preferences › Compute & MCP** (or open the one-time URL printed in the bridge terminal). It opens a live inspector in its own tab that keeps running even if you reload NuoCAD:
<!-- /edition -->
<!-- edition:electron -->
While the built-in MCP listener is running, click **Open MCP Debug Window** in **Preferences › Compute & MCP**. It opens a dedicated **NuoCAD MCP Debug** window showing live MCP traffic:
<!-- /edition -->

- **Calls:** The agent's tool calls and resource reads in real time (the live 3D view's own requests are left out), with arguments, revision diffs (`r3→r4`), timings, and refusals.
- **Agent canvases:** Each session's latest screenshot plus a **Look** button to render with face/edge/body/sketch labels.
- **What an agent sees now:** The exact instructions, tool schemas, and state snapshot agents receive.
- **Export:** Download a full JSON transcript for bug reports or a `.calls.json` regression test for `tests/sessions/`.

## Troubleshooting

<!-- edition:web -->
- **Status stays on "Linking to the bridge…":** Check whether Chrome displayed a **Local Network Access** permission prompt in the address bar and click **Allow**. A blocked permission looks identical to a stopped bridge from inside the web page.
- **Bridge not found on port 8765:** If another process uses port `8765`, `nuocad-bridge` automatically binds the next free port (`8766`–`8774`). NuoCAD scans those ports and offers a **Use It** button in **Preferences › Compute & MCP**. Re-run `npx --no-install nuocad-bridge --mcp-setup` to print the active port.
- **Origin refused (403 in bridge terminal):** Set `allowedOrigins` in `~/.config/nuocad/bridge.json` to include `{{origin}}` along with any default origins (`https://nuocad.com`, `http://localhost:5173`) you still need, then restart the bridge.
- **Pairing code expired or forgotten:** Pairing codes expire after 5 minutes (or 5 wrong attempts) and the bridge prints a fresh one. To revoke all paired browsers, run `npx --no-install nuocad-bridge --unpair`.
- **Another tab holds the link:** Click **Take Over** in **Preferences › Compute & MCP** to move the agent connection to this tab.
- **Offline / headless work without a tab:** Even when no browser tab is linked, `nuocad-bridge` and `nuocad-mcp` can serve a headless CAD design and move seamlessly into your tab once it links (as long as no design change landed yet).
<!-- /edition -->

<!-- edition:electron -->
- **Connection refused on `{{mcpUrl}}`:** Confirm local MCP agent access is enabled in **Preferences › Compute & MCP** and verify the configured port number.
- **401 Unauthorized:** Click **Copy Setup Commands** again and re-add the server so your client uses the exact bearer token stored in `~/.config/nuocad/bridge-mcp-token` (shared between NuoCAD Desktop and `nuocad-bridge`).
- **Port already in use:** If `nuocad-bridge` or another instance holds the configured port, click **Use Port `<N>`** in **Preferences › Compute & MCP** (or stop the other bridge) and update your client URL.
- **No active window (`Unavailable`):** Keep a design window open in {{appName}}. Closing all windows stops the active CAD executor; reopening a window restores it.
<!-- /edition -->
- **Export refused with `Disabled`:** A clearance or overlap requirement in the design is currently failing. Fix the geometry or explicitly instruct the agent to pass `proceed: true`.
- **Conflict or stale revision:** Every mutation checks `expected_revision` so human edits and agent edits never silently overwrite each other; ask the agent to re-read `get_state` and retry. When `file.save` returns `Conflict`, another design is already at that path or the design on disk changed since it was opened or saved, and nothing was written: have the agent save to another path, or pass `overwrite: true` once you agree to replace what is there.

## Further reading

- [Compute & MCP Bridge Reference](compute-bridge.md) — security model, HTTP API, configuration, and MCP Debug Window details.
- [NuoCAD Agent Plugin README](../plugins/nuocad/README.md) — Claude Code, Codex, and Antigravity plugin installation, cache layout, and workspace rules.
- [NuoCAD Library & Custom MCP Servers](library.md) — embedding `nuocad/mcp`, `nuocad/mcp/server`, and custom extensions.
- [CAD API & MCP Contract](cad-api.md) — command catalogue, `Meta` contract, semantic entity references, and error taxonomy.
