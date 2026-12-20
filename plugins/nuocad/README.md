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

## What it runs and fetches

- **On start:** `node bin/nuocad-mcp.mjs`, the launcher in this folder. It runs `npx`, which downloads and caches:
  - NuoCAD's release tarball for the plugin's version, from GitHub
    (`https://github.com/ungerik/NuoCAD/releases/download/v0.1.0/nuocad-0.1.0.tgz`);
  - `@modelcontextprotocol/sdk` 1.32.2 from npm;
  - the npm packages NuoCAD depends on, among them replicad and its OpenCASCADE WebAssembly (about 23 MB) and
    planegcs.
- **While it runs:** nothing over the network. The design stays on the machine; files are read and written only in
  the folder below.

## Running it from a checkout

To run NuoCAD's development version instead of the release (or before a release exists), point the plugin at a
checkout. Set this in the environment the harness starts in:

```sh
git clone https://github.com/ungerik/NuoCAD && cd NuoCAD && bun install --frozen-lockfile
export NUOCAD_MCP="$PWD/src/lib/nuocad-mcp.ts"   # runs under bun, no build needed
```

`NUOCAD_MCP` may also name a built `dist/lib/nuocad-mcp.js` (after `bun run build:lib`) or an installed package's
`node_modules/.bin/nuocad-mcp`.

## Where files go

The server opens and saves `.nuocad` files in one folder and nowhere else:

1. `NUOCAD_WORKSPACE`, when it is set;
2. else the folder the harness was started in (Claude Code gives it directly; for Codex the launcher reads `PWD`);
3. else the home directory, with a note on the server's stderr.

## Not yet

- **Exports to disk.** `file.save_mesh` (STL, 3MF) returns the file's contents in the reply instead of writing a file.
- **STEP** import and export.
- **Working in the open app.** An agent can already work in the NuoCAD tab you have open, through `nuocad-bridge`
  (`docs/plans/2026-12-18-agent-views.md`). The plugin's server does not switch to the tab on its own yet; that comes
  with step V10 of that plan.

The plan for the plugin is `docs/plans/2026-12-20-agent-plugin.md`.

## Licence

Business Source License 1.1, the same as NuoCAD's (`LICENSE`).
