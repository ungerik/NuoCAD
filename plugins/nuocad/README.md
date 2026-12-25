# NuoCAD plugin for Claude Code, Codex and Antigravity

Lets a coding agent design parts in NuoCAD, a parametric CAD whose history replays. The agent sketches, constrains,
extrudes, fillets and drills through NuoCAD's MCP tools, looks at the result in pictures NuoCAD draws, and measures
it. Requirements such as "B keeps at least 0.5 mm from A" are kept in the design's history. NuoCAD checks them again
whenever an earlier step changes, and an export is refused while one fails unless the agent is told to proceed.

What it contains:

- `nuocad`, an MCP server: NuoCAD's `nuocad-mcp` running locally over stdio, with no browser and no account.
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

It changes nothing on disk: the design lives in the server's memory until the agent is asked to save it, and then
only as a `.nuocad` file in the folder under "Where files go".

## Prerequisites

- Node.js 20 or newer, with its npm (the launcher uses the npm beside `node`, else the one on `PATH`).
- Network access to registry.npmjs.org and github.com on the first start, to install the runtime. None afterwards.
- No account, no API key, no NuoCAD installation, no browser.

## Authentication

None. The plugin asks for no credentials and stores none.

## What it runs and fetches

- **On start:** `node bin/nuocad-mcp.mjs`, the launcher in this folder. It runs `nuocad-mcp` from the runtime that
  `package.json` and `package-lock.json` in this folder pin, every package at an exact version with its sha512.
- **The first start** installs that runtime, once: `npm ci --ignore-scripts` (no package's install scripts run) into
  a cache folder outside the plugin, about 90 MB on disk. npm downloads:
  - NuoCAD's release tarball for the plugin's version, from GitHub
    (`https://github.com/ungerik/NuoCAD/releases/download/v0.1.0/nuocad-0.1.0.tgz`);
  - from registry.npmjs.org: `@modelcontextprotocol/sdk` 1.32.2, replicad and its OpenCASCADE WebAssembly (about
    23 MB), planegcs, and the packages they depend on: 103 packages, 104 with the release tarball.

  The cache folder is `NUOCAD_CACHE` when set (a relative path counts from the home folder), else `~/Library/Caches/nuocad` (macOS), `%LOCALAPPDATA%\nuocad\Cache`
  (Windows) or `~/.cache/nuocad` (elsewhere). Each lockfile gets its own `runtime-<version>-<hash>` folder there,
  which every start marks as used; an install removes runtimes of other lockfiles unused for 30 days, and any old one
  can be deleted by hand at any time. A runtime counts as installed only with the mark its install writes last, so a
  runtime a cache cleaner thinned out is moved aside and installed again.
- **While it runs:** nothing beyond this machine. The design stays on the machine; files are read and written only in
  the folder below. In NuoCAD `v0.2.0` and newer (once the plugin's lockfile is updated past `v0.1.0`, or now through
  `NUOCAD_MCP` from a checkout) it also reads the port and access token `nuocad-bridge` keeps in
  `~/.config/nuocad` and asks that bridge on `127.0.0.1` whether a NuoCAD tab is linked ("Working in the open app"
  below). `PRIVACY.md` says the same as a privacy notice.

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

## Running it from a checkout

To run NuoCAD's development version instead of the release, point the plugin at a checkout. Set this in the environment the harness starts in:

```sh
git clone https://github.com/ungerik/NuoCAD && cd NuoCAD && bun install --frozen-lockfile
export NUOCAD_MCP="$PWD/src/lib/nuocad-mcp.ts"   # runs under bun, no build needed
```

`NUOCAD_MCP` may also name a built `dist/lib/nuocad-mcp.js` (after `bun run build:lib`) or an installed package's
`node_modules/.bin/nuocad-mcp`.

## Where files go

The server works in one folder and nowhere else: in the pinned `v0.1.0` runtime it opens and saves `.nuocad` projects
and `.jsonl` logs there, and reads the image files an agent names for a canvas there; in standalone headless NuoCAD
`v0.2.0` and newer (through `NUOCAD_MCP` or once the plugin's lockfile is updated) it also reads STEP, mesh and
reference-picture files (`file.insert_step`, `file.insert_mesh`, linked STEP files, `inspect.compare_picture`) and
writes STL, 3MF, DXF and STEP exports there (when connected to an open NuoCAD app tab, `file` serves linked-file
handlers only). The folder is:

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

## Not yet

- **Exports to disk.** In the pinned `v0.1.0` runtime, `file.save_mesh` (STL, 3MF) returns the file's contents in the
  reply instead of writing a file. In standalone headless `nuocad-mcp`, writing `file.save_mesh`, `sketch.export_dxf`
  and `file.export_step` to a `path` through the `file` tool shipped in NuoCAD `v0.2.0` (when connected to an open app
  tab, `file` serves linked-file handlers only); the plugin gets it once its runtime lockfile is updated past
  `v0.1.0`, or now through `NUOCAD_MCP` from a checkout.
- **STEP** import and export (`file.insert_step`, `file.export_step`) shipped in NuoCAD `v0.2.0` (#66); the plugin
  gets them once its runtime lockfile is updated past `v0.1.0`, or now through `NUOCAD_MCP` from a checkout.
- **Working in the open app.** Step V10 of `docs/plans/2026-12-18-agent-views.md` (shipped in NuoCAD `v0.2.0`, #69)
  lets the server start on a design of its own and move into the NuoCAD tab you have open once one links
  to `nuocad-bridge` on this machine, as long as the agent has made no change yet. The plugin gets it once its runtime
  lockfile is updated past `v0.1.0`, or now through `NUOCAD_MCP` from a checkout.

The plan for the plugin is `docs/plans/2026-12-20-agent-plugin.md`.

## Licence

Business Source License 1.1, the same as NuoCAD's (`LICENSE`).
