# NuoCAD plugin for Claude Code, Codex and Antigravity

Lets a coding agent design parts in NuoCAD, a parametric CAD whose history replays. The agent sketches, constrains,
extrudes, fillets and drills through NuoCAD's MCP tools, looks at the result in pictures NuoCAD draws, and measures
it. In clients that show MCP Apps it can also put a live 3D view of the design into the chat (`show_design`), where you
can click a part to tell the agent which one you mean. It imports STEP files and exports STEP, STL and 3MF.
Requirements such as "B keeps at least 0.5 mm from A" are kept in the design's history. NuoCAD checks them again
whenever an earlier step changes, and an export is refused while one fails unless the agent is told to proceed.

What it contains:

- `nuocad`, an MCP server: NuoCAD's `nuocad-mcp` running locally over stdio. It needs no browser and no account, and
  works in the NuoCAD you have open when you let agents in there ("Working in the open app" below).
- Two skills:
  - `design-part`: how to build and change a part so that later changes keep its intent.
  - `verify-design`: how to measure gaps and overlaps, and record what must stay true.

  Each skill ends with a worked example, and `tests/agent-plugin.test.ts` runs every example against the server.

## Install

| Harness | Install | Update |
|---|---|---|
| Claude Code | `claude plugin marketplace add ungerik/NuoCAD`, then `claude plugin install nuocad@nuocad` | automatic, or `claude plugin update nuocad@nuocad` |
| Codex | `codex plugin marketplace add ungerik/NuoCAD`, then `codex plugin add nuocad@nuocad` | at Codex's start |
| Antigravity | from a clone of the repository: `agy plugin install <clone>/plugins/nuocad` | install again after a pull |

Start a new session afterwards. The skills appear as `nuocad:design-part` and `nuocad:verify-design` (in Codex as
`$design-part` and `$verify-design`).

## First prompt

> Use design-part to model a 60 × 40 × 5 mm mounting plate with four 3.4 mm holes 5 mm from each corner, then show
> it from the top.

It changes nothing on disk: the design lives in the server's memory until the agent is asked to save or export it, and
then only in the folder under "Where files go". With NuoCAD open and Agent access on, the plate is built in the design
open there instead, where Undo takes it back.

## Prerequisites

- Node.js 20 or newer, with its npm (the launcher uses the npm beside `node`, else the one on `PATH`).
- Network access to registry.npmjs.org and github.com on the first start, to install the runtime. None afterwards.
- No account, no API key, no NuoCAD installation, no browser.

## Authentication

None. The plugin asks for no credentials and stores none. To reach a NuoCAD open on this machine it reads the access
token that `nuocad-bridge` or the desktop app made there ("What it runs and fetches").

## What it runs and fetches

- **On start:** `node bin/nuocad-mcp.mjs`, the launcher in this folder. It runs `nuocad-mcp` from the runtime that
  `package.json` and `package-lock.json` in this folder pin, every package at an exact version with its sha512.
- **The first start** installs that runtime, once: `npm ci --ignore-scripts` (no package's install scripts run) into
  a cache folder outside the plugin, about 180 MB on disk (35 MB to download). npm downloads:
  - NuoCAD's release tarball for the plugin's version, from GitHub
    (`https://github.com/ungerik/NuoCAD/releases/download/v0.12.0/nuocad-0.12.0.tgz`);
  - from registry.npmjs.org: `@modelcontextprotocol/sdk` 1.32.3, replicad and its OpenCASCADE WebAssembly (two
    builds of about 23 MB each), planegcs, the libraries of NuoCAD's user interface, which its package names but this
    server does not load (React, Base UI, Lucide's icons), and the packages all of these depend on: 120 packages, 121
    with the release tarball.

  The cache folder is `NUOCAD_CACHE` when set (a relative path counts from the home folder), else `~/Library/Caches/nuocad` (macOS), `%LOCALAPPDATA%\nuocad\Cache`
  (Windows) or `~/.cache/nuocad` (elsewhere). Each lockfile gets its own `runtime-<version>-<hash>` folder there,
  which every start marks as used; an install removes runtimes of other lockfiles unused for 30 days, and any old one
  can be deleted by hand at any time. A runtime counts as installed only with the mark its install writes last, so a
  runtime a cache cleaner thinned out is moved aside and installed again.
- **While it runs:** nothing beyond this machine. The design stays on the machine; designs, imports and exports are
  read and written only in the folder under "Where files go". To find a NuoCAD open on this machine, the server also
  reads three files in `~/.config/nuocad` (`$XDG_CONFIG_HOME/nuocad` when that is set): the bridge's settings
  (`bridge.json`, which may name another folder for the other two), and the port and access token that `nuocad-bridge`
  or the desktop app keep there (`bridge-current.port`, `bridge-mcp-token`). When there are a port and a token, it asks
  that program on `127.0.0.1` whether a NuoCAD tab or window is linked. `PRIVACY.md` says the same as a privacy notice.

## When something fails

- **The first start cannot install the runtime** (offline, a proxy, npm missing): the server does not start, the
  harness lists it as failed, and stderr carries npm's own message followed by "npm ci failed (1); npm's message is
  above. The first start downloads from registry.npmjs.org and github.com". Nothing half-installed is used: the
  runtime is moved into place only when npm finished, and the next start tries again. A harness that gives up on a
  slow first start stops npm with the launcher, and the install folder is removed; if the launcher is killed outright,
  its `.install-*` folder stays in the cache until a later start removes it, once it has gone untouched for an hour
  (an install in progress touches its folder every minute). A start that
  keeps timing out on a slow connection needs a longer start timeout: Codex's file asks for 300 s; in Claude Code set
  `MCP_TIMEOUT` (milliseconds) before starting it.
- **`NUOCAD_WORKSPACE` names no folder:** the launcher exits with code 2 and says so on stderr, before starting
  anything.
- **A command the server refuses** (unknown id, wrong params, a stale revision): the reply carries a code, a fix and
  "nothing was changed"; the design is as it was.
- **An export while a requirement fails:** refused with `Disabled` until the design is
  fixed or the agent is told to proceed (`proceed: true`).
- **The open NuoCAD goes away** (the tab or window is closed or reloads, or the bridge stops) while the agent works in
  it: calls answer `Unavailable` until it is linked again. The server does not go on with a design of its own.

## Running it from a checkout

To run NuoCAD's development version instead of the release, point the plugin at a checkout. Set this in the environment the harness starts in:

```sh
git clone https://github.com/ungerik/NuoCAD && cd NuoCAD && bun install --frozen-lockfile
scripts/kernel/sketch-file.sh && scripts/kernel/fetch.sh   # or scripts/kernel/dev.sh release (Docker) where no module is published
export NUOCAD_MCP="$PWD/src/lib/nuocad-mcp.ts"   # runs under bun, no build needed
```

`NUOCAD_MCP` may also name a built `dist/lib/nuocad-mcp.js` (after `bun run build:lib`) or an installed package's
`node_modules/.bin/nuocad-mcp`.

## Where files go

The server works in one folder and nowhere else. There it opens and saves `.nuocad` projects and `.jsonl` logs, writes
exports (STL, 3MF, STEP and a sketch's DXF), reads the STEP, mesh and image files an agent names, and reads the design
files it compares with `inspect.compare_designs`, without opening them. A save or an export replaces a file of the same
name, but an export never replaces the open design's own file. The folder is:

1. `NUOCAD_WORKSPACE`, when it is set;
2. else the folder the harness was started in (Claude Code gives it directly; Codex starts the server with a cleared
   environment, so `codex.mcp.json` passes `PWD` through and the launcher reads it);
3. else a `NuoCAD` folder in the home directory, created when missing, with a note on the server's stderr; never
   the home directory itself, where a save could replace other files. The ChatGPT desktop app and Antigravity give no
   project folder, so there the files go to `~/NuoCAD` unless `NUOCAD_WORKSPACE` is set, until the server takes its
   folder from the client (MCP roots, step G3 of the plan).

Every start names the folder and where it came from on stderr (`nuocad plugin: working in … (from PWD)`), which the
harness shows in its MCP server log. Under Codex, `PWD` is the folder the shell was in when Codex started: right for
`cd project && codex`, wrong for `codex -C project` started elsewhere and often wrong in the IDE extension or the
desktop app. There, set `NUOCAD_WORKSPACE`.

## Working in the open app

The server starts on an empty design of its own, which nobody sees. When a NuoCAD on this machine lets agents in, it
works there instead, in the design you have open: you see each step as it lands, and Undo takes it back.

- **Letting it in:** turn on "Let a local agent work in this tab (MCP)" in NuoCAD under Preferences › Compute & MCP (in
  the desktop app it reads "in this window"). A browser tab also needs `nuocad-bridge` running and paired; the desktop
  app needs nothing else. Help › MCP Tutorial in the app has the steps. Turned off, the agent keeps to a design of its
  own.
- **When it moves:** at the start, or later when a tab links, as long as the agent has changed nothing in its own design
  and has opened, saved or exported no file yet. After that it stays with its own design and says so once. The reply
  after a move says that it moved.
- **Files:** in the open app the agent's commands save no files and open or import none: you do that in the app. An
  export answers the agent with the file's contents, and linked STEP files can be read again where the browser already
  lets the page read them.
- **Asking you:** in versions after `v0.12.0` (the plugin still installs `v0.12.0`; run from a checkout with `NUOCAD_MCP`
  above to try it now), the agent can open a card over the model asking you to pick geometry or adjust a value (`user`
  tool), and hear what you select, change or open in the app (including through MCP Events in clients that support it).
- **Mouse and keyboard:** off, unless you also turn on "Let the agent use the mouse and keyboard" on the same page. Then
  the agent can click and type in the app as you do. That includes Ctrl+S, which saves the design to the file it is open
  from, in whatever folder that file is.

The plan for the plugin is `docs/plans/2026-12-20-agent-plugin.md`.

## Licence

Business Source License 1.1, the same as NuoCAD's (`LICENSE`).
