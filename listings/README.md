# Listings: NuoCAD's plugin in other plugin directories

Prepared, not submitted. The owner decided on 2026-12-20: "we want to have everything prepared for listings, but not
list NuoCAD right now" (decision 3 of `docs/plans/2026-12-20-agent-plugin.md`). This folder and two scripts hold
what each directory needs. Nothing here is pushed, uploaded or submitted by any script. Each listing waits until the
owner asks for that one.

NuoCAD's own marketplace (this repository: `claude plugin marketplace add ungerik/NuoCAD`, the same for Codex) is not
a listing in this sense and needs no one's review.

| Directory | Ready | Check it | Left for the owner |
|---|---|---|---|
| Anthropic's Claude plugin directory (claude.ai/directory/manage) | the plugin folder as it is: `LICENSE`, `license` in `plugin.json`, a README that names everything the plugin runs and fetches, every package pinned in `package.json` and `package-lock.json` at the plugin's root | `claude plugin validate plugins/nuocad`; the portal's **Validate** runs the full checklist | run **Validate** in the portal; tick its four acknowledgements; submit |
| `openai/community-plugins` (Codex's community marketplace) | the plugin folder, a `test:nuocad` master suite (`community-plugins/tests/nuocad/`), its CI workflow, the marketplace entry and script line (`community-plugins/additions.json`) | `scripts/listing-community-plugins.sh` clones the repository, adds all of it, and runs `validate:marketplace`, the marketplace tests and `test:nuocad` | choose the plugin folder's licence; fork, open the pull request, and sign OpenAI's CLA in it |
| OpenAI's plugin directory (ChatGPT desktop, "Skills only" route) | a ZIP with the runtime bundled, marked desktop only, with support, privacy and terms URLs | `scripts/listing-openai-zip.sh` builds `dist/listings/nuocad-openai-desktop-<version>.zip` | get the organisation allowlisted for local MCP; verify the developer identity; upload |

## Anthropic's Claude plugin directory

What the pre-submission checklist (claude.com/docs/plugins/pre-submission-checklist) asks, and where the plugin
stands:

- **Blocks if missing:** `.claude-plugin/plugin.json` with a valid name (yes); a README of at least 40 words outside
  code blocks (about 1,600); a `LICENSE` or `license` (both).
- **Launchers:** "Start each local MCP server by running a file in the plugin with plain arguments, such as
  `node ${CLAUDE_PLUGIN_ROOT}/server.js`". `.mcp.json` does exactly that. The launcher used to run a pinned `npx`,
  which the directory holds for a reviewer even when pinned. It now installs from the lockfile instead, which the
  checklist recommends: "a lockfile in the root of the plugin folder that pins every package".
- **Still held for a reviewer, by design:** "`package.json` beside `package-lock.json` ... in the root of the plugin
  folder is held". The alternative, shipping the code in the plugin, is ruled out by "Keep every file that isn't an
  image or font under 256 KiB": the OpenCascade WebAssembly alone is 23 MB. So a person reviews the listing either
  way.
- **Limits:** at most 512 files, text files under 256 KiB, images the only binaries. The security tests in
  `community-plugins/tests/nuocad/security/` check these too.
- **README:** "Describe in the README everything the plugin runs, sends, or fetches". See its sections "What it runs
  and fetches", "Where files go", "Working in the open app" and "When something fails", and `PRIVACY.md`.

## `openai/community-plugins`

The repository's own rules (its `CONTRIBUTING.md`, `AGENTS.md`, `docs/review-and-publish.md`):

- The plugin goes in `plugins/nuocad/`, the tests in `tests/nuocad/{unit,security,integration,support}`, and one
  master command, `npm run test:nuocad`, in the root `package.json`, which the marketplace-wide CI also runs.
- One workflow with one job runs the master suite on Node 22.19, 24 and 26 in sequence:
  `community-plugins/.github/workflows/nuocad.yml`. It is modelled on the repository's Local Review Workbench workflow,
  with the same pinned actions.
- The tests are plain `node --test` files with no dependencies, so they run from a cold checkout. The integration
  test installs the runtime from the lockfile into an empty cache and runs both skills' worked examples. It also
  covers two safe failures: no folder to work in, and a first start that cannot download. `NUOCAD_OFFLINE=1` skips
  the two download tests, and the run reports them as skipped. This repository runs the suite that way in
  `tests/agent-plugin.test.ts`, so `bun run test` and `scripts/test.sh` include it.
- `scripts/listing-community-plugins.sh` is the full rehearsal: a fresh clone, the contribution copied in, and the
  repository's own checks plus `test:nuocad`. It last passed on 2026-12-20: `validate:marketplace`, 14 of 14
  marketplace tests, 19 of 19 NuoCAD tests.
- **Left for the owner.**
  - **The licence.** Contributions come under OpenAI's CLA, a perpetual, irrevocable, royalty-free licence to
    OpenAI and to recipients. So the plugin folder would in effect be offered on permissive terms. The two options
    are (a) license the plugin folder under Apache-2.0 while NuoCAD's runtime stays BSL 1.1, which is what the
    Fusion and NX plugins do; or (b) stay out of this repository. The script copies the folder with its BSL 1.1
    `LICENSE` and says so.
  - **The CLA.** It is signed by posting the sentence `CONTRIBUTING.md` gives, in the pull request.
- **What the pull request must describe:** what the plugin does and for whom; what it executes, reads, writes and
  sends; dependencies; authentication; how to reproduce a success and a safe failure; the tests run. The plugin's
  README and this folder have each of these.

## OpenAI's plugin directory (ChatGPT desktop)

- **The route.** A local MCP server is listed only through "Skills only" with a ZIP upload, desktop only, and
  "Local MCP submissions are limited to approved partners". Approval means asking an OpenAI representative to
  allowlist the submitting organisation's ID. Every submission also needs a verified individual or organisation.
  Both are the owner's steps.
- **The ZIP.** `scripts/listing-openai-zip.sh` builds a Codex-format package:
  - `.codex-plugin/plugin.json` with `"requires_local_executor": true` and `supportURL`, `privacyPolicyURL`
    (`plugins/nuocad/PRIVACY.md`) and `termsOfServiceURL` (the BSL 1.1 `LICENSE`);
  - `.mcp.json` with a stdio entry, `node ${PLUGIN_ROOT}/bin/nuocad-mcp.mjs`;
  - the skills, icon, README and licence;
  - the runtime in `runtime/node_modules`, installed by `npm ci --ignore-scripts`, which the launcher runs without
    installing anything ("Include the server and its dependencies in the package").

  The runtime is JavaScript and WebAssembly only, with no native binaries, so one ZIP serves macOS, Windows and
  Linux. With v0.10.0 it is about 41 MB with about 14,000 files, 182 MB unpacked. Checked on 2026-12-24: unpacked, the
  server started from the bundled runtime with npm forced offline and an empty cache, and it created no cache.
- **Open questions for when this listing is wanted.**
  - The desktop app gives the server no project folder, so designs are saved in `~/NuoCAD` unless
    `NUOCAD_WORKSPACE` is set. Step G3 of the plan (the folder from MCP roots) fixes that; it should come first.
  - The terms URL points at the licence. A separate terms page is the owner's call.
  - The newer "portable" package format (root `plugin.json` and `mcp.json`) was not built, because the Codex format
    is the one tested here.
  - The directory's guidelines also ask plugins to "function reliably in ChatGPT on both desktop and mobile", and
    desktop-only plugins are the exception to that.
