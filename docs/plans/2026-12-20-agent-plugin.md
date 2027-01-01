# Plan: NuoCAD as a plugin for Claude Code, Codex and Antigravity

**Status:** started 2026-12-20 at the owner's request ("start with implementation"), after #62 (agent views) landed.
G1 (packaging, launcher, two skills with tested examples) built 2026-12-20. The owner chose a release tag (decision 1)
and let AI workflows come first (decision 2) the same day; G2 is the tag. Listings beyond NuoCAD's own marketplace
are prepared but not submitted (decision 3).

## Summary

- A harness plugin is a folder holding a manifest per harness, skills, and an MCP configuration that starts a local
  server. `plugins/nuocad/` is that folder; the repository root is its marketplace for Claude Code
  (`.claude-plugin/marketplace.json`) and Codex (`.agents/plugins/marketplace.json`). Antigravity installs the folder.
- The server is `nuocad-mcp`, as it is: headless, stdio, with pictures drawn in software (agent views V4). A small
  launcher (`plugins/nuocad/bin/nuocad-mcp.mjs`) finds it and the folder the design's files live in.
- The skills are workflow, not a second copy of the server's instructions. `design-part` covers building and changing a
  part so that later changes keep its intent. `verify-design` covers measuring, recording requirements, and what
  happens when one fails. Each ends with a worked example that `tests/agent-plugin.test.ts` runs, call by call,
  against a real server started through the launcher. This is the agent-interface plan's "skills checked against the
  registry" (stage 4), done for the plugin's skills.
- This fills in design.md's Distribution Plan, whose skill bullet was proposed 2026-10-14 ("an Agent Skills plugin for
  Claude Code, Codex, Cursor and Gemini, at one manifest each"). It replaces "connect either edition's local listener"
  with a server the plugin starts itself.

## Where this came from

- **OpenAI's community plugins** (researched 2026-12-16 from the Physical Engineering video; `openai/community-plugins`):
  - Physical Engineering is a *workflow* plugin (design, verify, hand off) over someone else's CAD (build123d through
    text-to-cad).
  - Autodesk Fusion and Siemens NX are *CAD-tool* plugins: a typed control layer over one CAD program, a local stdio
    server (`node ./mcp/server.mjs`, `cwd: "."`), and skills per task.
  - They exchange designs as STEP files and evidence folders. NuoCAD is a CAD-tool plugin with the verification
    built into the design (`2026-12-16-clearance-requirements.md`, which took its contract from Physical Engineering's
    `references/fit.md`).
- **design.md**, "Open-source CAD skills" (2026-10-14): ship the format, re-author the content; skills as routers;
  self-contained files, since Codex's `plugin add` drops symlinks; pin the runtime version.
- **The agent-views plan** (`2026-12-18-agent-views.md`): V0 to V5 and V7 to V10 built (V6, Electron, waits for an
  Electron edition). V10 (`nuocad-mcp` with no design file relaying to the open tab when one is linked, else headless)
  is what makes the plugin's server reach the user's tab without a change to the plugin, since the plugin moved to
  `v0.10.0` (2026-12-24).

## What each harness reads

| Harness | Manifest | MCP configuration | Skills |
|---|---|---|---|
| Claude Code | `.claude-plugin/plugin.json` | `.mcp.json`, the launcher by `${CLAUDE_PLUGIN_ROOT}`; started in the project folder | `skills/` |
| Codex | `.codex-plugin/plugin.json` (`interface` for the listing) | `codex.mcp.json` (named by the manifest), `cwd: "."` so the relative launcher path resolves; it then runs in the plugin's folder | `skills/` |
| Antigravity | `.antigravity-plugin/plugin.json` | `mcp_config.json`, the launcher relative to the plugin | `skills/` |

Codex resolves a relative `command` or `args` against the session's folder unless `cwd` is set, and passes
`${CLAUDE_PLUGIN_ROOT}` through literally (both reported in `openai/codex` issues; the community plugins set `cwd: "."`). So it gets its own file: one shared `.mcp.json` cannot serve both. The
three manifests carry the same name, version, description and licence; the test holds them equal to `package.json`.

## The launcher

`bin/nuocad-mcp.mjs`, plain Node without dependencies (the plugin folder has no `node_modules`):

- **The server.** It runs `NUOCAD_MCP` when that is set: a `.js` file under Node, a `.ts` file under bun (a checkout's
  `src/lib/nuocad-mcp.ts`), anything else as a program. Else a runtime bundled in the plugin folder
  (`runtime/node_modules`, which only the ZIP for OpenAI's directory carries). Else the runtime the plugin's own
  `package.json` and `package-lock.json` pin: the release tarball of the plugin's version, and the MCP SDK, replicad,
  OpenCascade and planegcs at the exact versions this repository tests with (the SDK is an optional peer of the
  package, the other three are peers whose ranges npm would otherwise resolve to their newest release). Every one of
  the packages (121 with `v0.12.0`) has its sha512 in the lockfile. The first start installs it with
  `npm ci --ignore-scripts` into a
  cache folder named after the lockfile's hash, in a fresh folder renamed into place only when npm succeeded.
  npm itself runs as this Node's own `npm-cli.js`, without a shell (a shell would split `C:\Program Files` on
  Windows). A start killed mid-install leaves an `.install-*` folder that a later start removes once it is an hour
  old; `codex.mcp.json` gives the first start 300 s. `scripts/plugin-runtime-lock.sh <version>` writes both files
  and sets the version in the manifests, after a release and in its own commit: the lockfile needs the published
  tarball, so the plugin pins a released version at or below `package.json`'s, and `.github/workflows/publish.yml` refuses to
  replace a published tarball whose bytes differ. The test holds the pins to the installed packages.
- **The environment under Codex.** Codex starts an MCP server with a cleared environment (an allowlist plus the
  names in `env_vars`), so `codex.mcp.json` passes every variable the launcher reads (`PWD` among them, which is how it
  finds the project) and the proxy variables npm needs; the test reads the launcher for `env.` names and checks each.
- **Why a lockfile and not npx** (changed 2026-12-20, step G6). G1 ran
  `npx --yes --package=@modelcontextprotocol/sdk@<exact> --package=<release tarball> -- nuocad-mcp`. Anthropic's
  directory holds even a pinned npx launcher for a reviewer and recommends "a lockfile in the root of the plugin
  folder that pins every package"; npx also resolved NuoCAD's peers to whatever was newest within their ranges.
- **The folder.** `nuocad-mcp` opens and saves files in its working directory only. The launcher takes
  `NUOCAD_WORKSPACE`, else its own working directory when that is outside the plugin (Claude Code), else `PWD` when
  that is (Codex starts it inside the plugin), else `~/NuoCAD`, created when missing, with a note on stderr. It never
  takes the plugin's folder, a cache the harness replaces on update, a filesystem root, or the home directory itself
  (a save there could replace any `.jsonl` under home, an agent's transcript among them; final review 2026-12-20). It
  names the folder and its source on stderr at every start, since Codex's `PWD` can be the wrong folder
  (`codex -C`, the IDE extension, the desktop app) until G3 takes the folder from MCP roots.

## Steps

| Step | What | Depends on | State |
|---|---|---|---|
| G1 Packaging and skills | the three manifests, two marketplace files, three MCP configurations, the launcher, `design-part` and `verify-design` with worked examples run by `tests/agent-plugin.test.ts`, the icon (the example plate, drawn by `nuocad-mcp`'s software renderer) | agent views V4 | built 2026-12-20 |
| G2 First release | tag `v0.1.0` so the launcher's npx route (replaced by the lockfile in G6) works without a checkout; check that `npx` installs the peers `nuocad-mcp` needs (replicad, OCCT, planegcs) from the tarball on a clean machine | decision 1 (taken) | tagged 2026-12-20 on `3ee6a2a4`; the npx command checked against the tarball with an empty npm cache |
| G3 Files on disk | `nuocad-mcp`'s file tool writes exports to a path (`file.save_mesh`, `sketch.export_dxf`), as the app's Save As does, instead of answering the bytes; MCP roots (the client's folders) as the file root where the client sends them, before the launcher's `PWD` guess | G1 | exports to a path, STEP too, in the plugin since it installs `v0.10.0` (2026-12-24); MCP roots planned |
| G4 The open tab | nothing in the plugin: V10 makes `nuocad-mcp` relay to a linked tab. The skills then say how to tell which one the agent is in, and `screenshot`'s `source: "viewport"` | agent views V9, V10 (both built 2026-12-20) | in the plugin since it installs `v0.10.0` (2026-12-24), checked against the released bridge; `design-part` says how to tell a design of the user's from an empty one; the skills do not use `source: "viewport"` yet |
| G5 Exchange and hand-off | a `hand-off` skill: properties (`document.metadata.set`), requirements met, exports; STEP, which is what the other CAD plugins exchange | nothing: STEP export and import (#66) are in the plugin since it installs `v0.10.0` (2026-12-24) | the skill is planned |
| G6 Eval and listings | the eval of the agent-interface plan (stage 4: fixed modelling tasks scored against oracle values) run with the plugin installed; then every listing beyond NuoCAD's own marketplace made ready to submit: a lockfile for what the launcher installs (Anthropic's directory), a skills-only, desktop-only variant (OpenAI's directory), the plugin folder's licence and a test suite for `openai/community-plugins`. Nothing is submitted until the owner says so | G2; decision 3 | listings prepared 2026-12-20 (`listings/README.md`): the lockfile, the community-plugins suite and rehearsal script, the OpenAI ZIP; licence of the plugin folder, CLA, allowlisting and identity are the owner's; the eval is planned |
| G7 Knowledge skills | design.md's router skills, one per knowledge domain, once `knowledge/` exists | the knowledge library | planned |

## Decisions

Taken by the owner on 2026-12-20:

1. **A first release tag, `v0.1.0`, is how the plugin reaches users without a checkout.** The release workflow attaches
   the tarball the launcher runs through npx. (Not npm, which design.md's open questions tie to the product split;
   not a bundle in the plugin folder, which would put the 23 MB OCCT WebAssembly into every marketplace clone.)
2. **AI workflows may come before the hand-testable app.** This lifts the 2026-10-19 gate for agent work: G3 to G6
   need not wait for milestone 5 (human testing).

3. **Prepare every listing, list none for now.** The owner decided on 2026-12-20: "we want to have everything
   prepared for listings, but not list NuoCAD right now". G6 makes each route below ready to submit; no submission,
   pull request or directory form goes out until the owner asks for that listing. One choice stays open inside it:
   the licence of the plugin folder for `openai/community-plugins`, option (a) or (b) below, which only matters once
   that listing is wanted. The licence check of 2026-12-20 (the owner asked for it) found:
   - **NuoCAD's own marketplace** (this repository): no gatekeeper; BSL 1.1 as it is. Built in G1.
   - **`openai/community-plugins`:** the repository is Apache-2.0, and all eight of its plugins are Apache-2.0. A
     contribution comes under OpenAI's CLA: "a perpetual, worldwide, non-exclusive, no-charge, royalty-free,
     irrevocable copyright license" to OpenAI and to recipients, plus a patent licence. Its review checklist says
     "Review each plugin's license and third-party notices before redistribution". Listing there means contributing
     the plugin folder (manifests, launcher, skills) on those terms, so in effect under a permissive licence. NuoCAD
     itself stays BSL 1.1: the launcher fetches it at run time and it is not contributed. Options:
     - (a) the plugin folder under Apache-2.0, the runtime BSL 1.1 (what the other CAD plugins look like: Fusion and NX
       are Apache-2.0 glue over licensed software);
     - (b) stay out of that repository and list through the directories below.
   - **Anthropic's Claude directory** (claude.ai/directory/manage): it "requires a license before it lists the
     plugin" (a `LICENSE` file or `license` in `plugin.json`) and names no licence type; the Software Directory Policy
     says nothing about licences. Its Terms were not read. It refuses a launcher that runs an unpinned or ranged npx
     package, and holds pinned ones for a reviewer. It wants the README to "describe everything the plugin runs,
     sends, or fetches", and a lockfile for a script that starts a server. G1 pins exact versions and the README lists
     what the launcher fetches; G6 added the lockfile (`plugins/nuocad/package-lock.json`, every package pinned with
     its sha512) and dropped npx.
   - **OpenAI's ChatGPT and Codex directory:** `license` is optional and no type is named. Public listings expect a
     remote HTTPS MCP server; a local server goes through a "Skills only", desktop-only route. NuoCAD's server is local
     by design (design.md: calls and pictures stay on the machine), so a listing there would be skills only, or wait
     for a hosted runtime (`2026-11-21-remote-runtime-findings.md`).

   Sources: `openai/community-plugins` (`LICENSE`, `CLA.md`, `CONTRIBUTING.md`, `docs/review-and-publish.md`);
   claude.com/docs/plugins/pre-submission-checklist and /submit; support.claude.com article 13145358 (the Software
   Directory Policy); developers.openai.com/plugins/plugin-guidelines and /codex/submit-plugins.

## Testing

- `tests/agent-plugin.test.ts`:
  - the manifests agree with `package.json` and each other;
  - the runtime's `package.json` and lockfile pin the release and the versions this repository tests with, every
    package from npm or the release with an sha512;
  - the skills' frontmatter is what a harness loads;
  - the launcher picks the server and the folder, keys the runtime by the lockfile's hash, and keeps only a finished
    install (a stand-in npm);
  - every command a skill names in backticks is one the server lists;
  - both worked examples run through the launcher over stdio, with their revisions, refs, the plate's volume, the
    saved file and the export refusal checked.
- By hand, after a change to a manifest: `claude plugin validate plugins/nuocad`, `claude plugin validate .` (the
  marketplace) and `agy plugin validate plugins/nuocad`. Antigravity warns that `.mcp.json` is Claude Code's file name;
  that is expected. Codex has no validate command; an install from a local marketplace
  (`codex plugin marketplace add <checkout>`) is the check.
- `listings/community-plugins/tests/nuocad/`, the suite for `openai/community-plugins` (`node --test`, no
  dependencies): manifests, README sections, launcher, the lockfile's pins and hosts, no personal paths or secrets,
  Anthropic's size limits, and end to end the first-start install into an empty cache with both worked examples and
  two safe failures. `tests/agent-plugin.test.ts` runs it with `NUOCAD_OFFLINE=1`, without the two tests
  that download, and checks the kit's marketplace entry and workflow.
- With network, by hand: `scripts/listing-community-plugins.sh` (the suite and the repository's own checks in a fresh
  clone of `openai/community-plugins`) and `scripts/listing-openai-zip.sh` (the desktop ZIP; unpack it and start
  `bin/nuocad-mcp.mjs` with npm offline to see it run from the bundled runtime). After a release:
  `scripts/plugin-runtime-lock.sh` writes the lockfile for the new version.
