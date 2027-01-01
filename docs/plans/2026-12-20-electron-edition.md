# Plan: NuoCAD's desktop edition on Electron

Written 2026-12-20 from `main` at `0898bad2`, at the owner's request ("implement NuoCAD's Electron edition"). Status:
**built**; EL1 (the window), EL2 (what the desktop does differently, the download link), EL3 (compute in the main
process), EL4 (packaging and the release workflow) and EL5 (updates) built the same day, and EL6 (the agent link, step
V6 of the agent-views plan) once PR #69 (agent views V5 and V7 to V10) reached `main` that evening. The owner chose the
platforms, signing, updates and the first release's scope the same day (decisions 1 to 4), and the notices, legal
links and wording of the release (decisions 5 to 7).

## Summary

- The desktop edition is the browser app in an Electron window: the same `dist/app` build, served to the window from
  `app://nuocad/`, with the CAD runtime in the same module worker. Nothing in `src/ui` forks for it; the app learns it
  runs on the desktop from `window.nuocadDesktop`, the preload's one narrow API.
- What the desktop adds over the browser is what a page cannot do: listen on loopback for local agents without a
  separately installed `nuocad-bridge` (design.md's ELECTRON-MCP, the agent-views plan's V6), run heavy compute jobs
  and local programs in the main process with the tokens held there (compute-bridge.md "Electron"), and install as an
  app.
- Six steps, all built. EL1 (the window, its security, a smoke test), EL2 (what works differently in the window, and a
  download link in the web edition), EL3 (compute in the main process), EL4 (packaging and releases for macOS,
  Windows and Linux), EL5 (updates installed in place) and EL6 (the agent link: Claude Code and Codex work in the
  window with no bridge). Decision 4 let the first release go without EL6; none has gone yet, so it can carry EL6.
- Builds come from GitHub Releases. The web app links straight to the file for the visitor's system through
  `https://github.com/ungerik/NuoCAD/releases/latest/download/<asset>`, with version-free asset names, and to the
  release page for all of them (owner, 2026-12-20).

## What earlier research decided

| Source | What it settled | Here |
|---|---|---|
| design.md, "Local MCP in browser and Electron" *(Decided 2026-10-15, amended 2026-12-19)* | Package the same UI as an Electron renderer. The main process hosts the shared MCP listener and forwards correlated MCP requests to the active renderer over a narrow preload/IPC API; no bridge, no pairing, no browser link. Node integration off, context isolation and the sandbox on, IPC senders and payloads validated, only packaged or trusted content loaded (Electron's IPC guide and security checklist govern the boundary). A closed window answers an explicit MCP error. Both editions bind loopback only and require a client credential. Bridge and app running together: only one binds the port, and the setup UI detects the occupied port and offers another | followed: EL1 (the security), EL6 (the listener, the credential, the port) |
| design.md, "Distribution Plan" | The Electron app packages the same UI with a main-process MCP listener and a narrow IPC adapter; Electron users have the listener bundled, browser users install the bridge | followed |
| design.md, "Next Steps": ELECTRON-MCP | Package the UI; host the shared Streamable HTTP listener in main; a constrained main/preload/renderer request channel; client credential handling; window and document selection; port-collision feedback; the same Claude Code and Codex calls work without the bridge, including close/reopen and a server sync rejection | EL1 packages the UI; EL6 is the rest. The sync rejection waits for DOCUMENT-SYNC, which neither edition has yet |
| design.md, success criterion 13 | A local MCP edit works in a normal browser and in Electron; the Electron edition needs no separately installed bridge | EL6's acceptance |
| `docs/compute-bridge.md`, "Electron" | The same `ComputeHost` runs in the main process (`src/compute/` has no DOM, `fetch` is a parameter); main runs local programs with the subprocess adapter's code and reaches a local vLLM with the openai-chat client: no port, no pairing, no CORS. The renderer calls `compute.run(task)` over preload IPC, with progress events and a cancel; the main process holds the tokens, the renderer never sees them | EL3 |
| `2026-12-18-agent-views.md`, row "V6 Electron", "V6 and the control channel", decisions 3 and 6 | Main runs the same forwarder as the bridge, serves `/mcp` and `/debug` on loopback, and links to the renderer over IPC carrying MCP's requests, not a control API: one tool implementation (`src/mcp/dispatch.ts`) in tab and window, so the debug window and V7 to V10 work in both. "Nothing in V0 to V5 assumes the browser beyond the link's transport" | EL6 |
| `2026-11-22-mcp-library.md`, "The example: an Electron app with its runtime in a worker" | An embedding app's Electron main process may run `nuocadTools` itself over a `MessageChannelMain` to the window's worker (`docs/library.md` shows the wiring) | NuoCAD's own edition does not: its view tools need the window's UI thread (the agent canvas, the user's camera and selection), so the tools stay in the renderer as V6 says. The library's way stays open to embedders such as Wingwright Studio |
| `2026-11-21-remote-runtime-findings.md` | The renderer runs the browser's V8, so the browser's WASM timings hold; a native kernel adds signing and shipping libraries | no native kernel |
| `TODOS.md`, "Left from the V5–V10 final review" (on #69's branch) | A tab answer the relay never gets leaves its call pending for good (the relay's send has no timer since V7) | EL6 gives every forwarded request an upper bound, and a window that reloads or crashes settles its calls `Unavailable` at once |

No step here departs from a decided section.

## Architecture

```
 MCP client (Claude Code, Codex)          MCP debug window
        │ Streamable HTTP + credential          │ /debug
        ▼                                       ▼
 ┌──────────── main process (Node) ── src/electron/main.ts ──────────────────────┐
 │  app://nuocad/ → dist/app (appFiles.ts: inside the folder only; CSP)          │
 │  guards: no navigation off the app, links to the browser, permissions         │
 │  EL3: ComputeHost (tokens here, safeStorage), subprocess and openai-chat      │
 │  EL6: the relay's forwarder on 127.0.0.1 (/mcp, /debug), tab port over IPC    │
 └──────────────────────────────┬────────────────────────────────────────────────┘
               preload.ts: window.nuocadDesktop (api.ts), fixed channels, checked both sides
                                ▼
 ┌──────────── renderer: the browser app, unchanged (src/ui) ────────────────────┐
 │  the CAD runtime worker; EL6: the agent link answering MCP requests           │
 │  (mcp/dispatch.ts) as the tab does, over IPC instead of the fetch stream      │
 └───────────────────────────────────────────────────────────────────────────────┘
```

- **Files.** `src/electron/main.ts` (the main process), `preload.ts` (CommonJS: a sandboxed preload is no module),
  `api.ts` (the API's types and channel names, imported by all three sides), `appFiles.ts` (pure URL-to-file mapping,
  content types, the policy). `vite.electron.config.ts` builds main and preload into `dist/electron`, beside the browser
  app in `dist/app`.
- **The binary's fuses.** The packaged app cannot be started as plain Node (`ELECTRON_RUN_AS_NODE`), with
  `NODE_OPTIONS` or with `--inspect`, loads only from its own `app.asar` and checks that file's hash (macOS and
  Windows): another program of the user's could otherwise run code in the main process, where the HF token is
  decrypted (`electronFuses` in `scripts/electron-package.ts`, after the final review of 2026-12-21).
- **The sandbox on Linux.** The window's renderer is sandboxed everywhere the AppImage is started with Chromium's
  sandbox available. It often is not: electron-builder 26 writes `--no-sandbox` into the AppImage's desktop entry
  (used by AppImageLauncher and appimaged), and the AppImage's start script adds it where unprivileged user
  namespaces are refused (Ubuntu 24.04's AppArmor default). There the renderer runs with the user's rights, so
  design.md's "the sandbox on" does not hold on Linux yet (TODOS.md).
- **The origin.** `app://nuocad/` is registered as a standard, secure scheme, so the page has an origin of its own:
  localStorage and the File System Access permissions persist in the app's user data, and the module worker and WASM
  load as on `https`. `file://` is never the page's origin.
- **The policy.** The HTML is served with `script-src 'self' 'wasm-unsafe-eval'` (OCCT and planegcs compile WASM;
  no `unsafe-eval`), no frames, no plugins, no form posts, and `connect-src` reaches the storage services by name
  (`STORAGE_HOSTS`, docs/plans/2026-12-21-file-storage.md) and nothing else past the app: since EL3 the compute
  providers are reached from the main process, and since EL6 agents reach the window over IPC.
- **Run.** `bun run electron` builds and opens the app; `bun run electron:dev` opens it on Vite's dev server, which only
  an unpackaged app follows (`NUOCAD_DEV_URL`). `--smoke` opens the window on a fresh profile and exits 0 once the
  CAD runtime answered, 1 with the reason otherwise.
- **Electron's version.** The newest stable release (npm's `latest` tag), pinned exactly: 45.8.2 on 2026-12-20 (the
  owner). A pin move is its own commit, with the smoke test green.

## Steps

| Step | Builds | Needs | Estimate (human / CC) |
|---|---|---|---|
| EL1 The window | `src/electron/` (main, preload, the API, app files), `app://nuocad/`, the guards (navigation, new windows, webviews, permissions, IPC sender), the native menu (app, Edit, Window; developer tools unpackaged), one instance, `bun run electron` and `electron:dev`, `--smoke` and `tests/electron.test.ts` | — | ~3 days / ~0.5 day — **built 2026-12-20** |
| EL2 Desktop differences | File › Open…, Save, Save As…, Choose Folder for Export on Save… and drag-in checked in the window, fixed where Electron differs; About names the desktop edition; the window title follows the design; links in Help to the browser; the web edition's Help › Download the Desktop App (the visitor's system's file, and all downloads) | EL1 | ~3 days / ~0.5 day — **built 2026-12-20**: the pickers, the microphone, the clipboard and storage are there in the window (the smoke run checks); title and edited mark; closing with unsaved changes asks; the page's NuoCAD › Quit NuoCAD quits as the native menu does (2026-12-26; not offered to agents: it ends the app and their own link with it); licences in a window of their own; Help › Download the Desktop App and About's links |
| EL3 Compute in main | compute-bridge.md "Electron": `ComputeHost` in main; `compute.run` / progress / cancel and the settings over IPC; tokens kept by main (`safeStorage`), never in the page's storage; the Local provider runs the bridge config's adapters (subprocess, openai-chat) in main; `connect-src` limited to the app and named storage services | EL1 | ~1 week / ~1 day — **built 2026-12-20** (`src/electron/compute.ts`, compute-bridge.md "Electron") |
| EL4 Packaging and releases | electron-builder; macOS (Apple silicon), Windows x64 and Linux x64 builds, macOS signed and notarized (decisions 1 and 2); version-free asset names; the release workflow builds for each new version on `main` or a tag pushed by hand, uploads to a draft release and publishes it once every file is there; the LGPL notices and source archives as the static release has them; `.nuocad` files open the app | EL2 | ~1 week / ~1 day — **built 2026-12-20** (`scripts/electron-package.ts`, `.github/workflows/release.yml`); macOS signed ad hoc until the owner's Apple secrets are in the repository (decision 2) |
| EL5 Updates | electron-updater from GitHub Releases, installing in place (decision 3): checked at start and daily, downloaded in the background, installed on quit or by Restart to Update (one that fails to install says so in a dialog and opens the window again); Help › Check for Updates; the app's own notice says what happens. macOS installs in place only into an app signed with a Developer ID (Squirrel.Mac): an ad hoc build (decision 2, until the secrets are set) says a new version is out and links its download instead | EL4 | ~3 days / ~0.5 day — **built 2026-12-20** (`src/electron/updates.ts`, `src/ui/updates.ts`; Preferences › General › Check for updates automatically turns the checks off). Not offered to agents: an update is the installed app's, not the design's or the view's, preferences have no MCP tool in either edition, and no agent reaches the desktop app before EL6 |
| EL6 Agent link (agent-views V6) | the relay's forwarder split from its HTTP tab routes, so a tab port comes over the fetch stream or IPC; `/mcp` and `/debug` on 127.0.0.1 in main with the bridge's Host check and client credential; the IPC link in the renderer answering through `mcp/dispatch.ts`; Agent access without pairing; the occupied port named and another offered; V9's port file; every forwarded request bounded; checked with Claude Code and Codex, close and reopen | EL1, #69 in `main` | ~1 week / ~0.5 day — **built 2026-12-20** (`src/electron/agentServer.ts`, `src/ui/agent/windowLink.ts`, `answerer.ts`; the relay's `link` and `maxCallMs`). Not V10's headless runtime: design.md has a closed window answer an explicit MCP error (below). Claude Code and Codex checked against the real window; a reload is checked in Node, not in Electron |

### EL4 in more detail: hosting and licences

- **Where downloads live.** Only GitHub Releases of `ungerik/NuoCAD`: the assets of a version tag's release, which
  `.github/workflows/publish.yml` publishes with the package and `.github/workflows/desktop.yml` then fills with the desktop
  files (marking it as the latest once all of them are up; built first in one release workflow below). electron-updater reads
  the same releases (EL5).
- **LGPL 2.1 §6.** The app conveys OCCT (through replicad-opencascadejs) and PlaneGCS as WASM, as nuocad.com does.
  Since the download sits on GitHub Releases, the `lgpl-sources-<hash>` release of the same repository is §6(d)'s
  "equivalent access to copy the above specified materials from the same place". So the desktop build carries the
  archive links in its `licences.txt` but not nuocad.com's §6(c) written offer, which binds that site's operator and is
  added only to its release (`VITE_LEGAL_LINKS=nuocad.com`, the source-offer work on
  `ungerik/source-offer-visitor-wording`). The archives' release stays up for as long as a desktop release that names it.
  The line that says the archives are "as nuocad.com ships them" gets the desktop's own wording.
- **Swapping the libraries.** The `.wasm` files stay unpacked beside `app.asar`, so a user can replace them (§6(b)'s
  spirit for a work that uses a library); on macOS that voids the signature, which the user re-signs ad hoc.
- **Electron's own notices.** Electron's `LICENSE` and Chromium's `LICENSES.chromium.html` ship inside the app, as
  electron-builder keeps them, and About links them.
- **Privacy.** The desktop app talks to GitHub to check for and download updates; the download link sends visitors to
  github.com. nuocad.com's privacy policy says so if it describes the app.
- **Electron's own LGPL libraries.** Electron ships FFmpeg as a library of its own (`libffmpeg.dylib`, `ffmpeg.dll`,
  `libffmpeg.so`), and Blink holds LGPL files from WebKit and KHTML, so the desktop download conveys their object code
  too, and the archives' release holds neither. The desktop's `licences.txt` makes a written offer (§6(c)) for FFmpeg's
  and Chromium's source at the versions its Electron builds them from (decision 5; `electronNotice` in
  `vite.config.ts`, built on `electronOffer`, the sibling of nuocad.com's `sourceOffer` from PR #85).
- **Which releases count.** The archives' tag is a hash of `licenses/sources.txt`, so several desktop versions share
  one archives' release, and a library update starts a new one. Every release whose files can still be downloaded
  keeps its archives' release up, not only the latest. The desktop build never uses `build:distribution`, which would
  put the archives beside the app (§6(a)) and make each download far bigger.
- **Since 2027-01-01 the desktop app has a workflow of its own** *(Owner)*, `.github/workflows/desktop.yml`, which starts once the
  version is published with its package; `docs/release.md`, "What the merge does", says how and why. What follows is how it was
  built first, in one release workflow.
- **The release workflow** (`.github/workflows/release.yml`): for each version, called by `deploy.yml` when
  a pull request is merged (`docs/release.md`), or on a version tag, the package check and one desktop job
  per system (`macos-15`, `windows-latest`, `ubuntu-latest`, each running `bun run package:desktop --<system>
  --release`); the publish job, which runs no dependency code, checks that the archives' release is public with every
  pinned file, uploads the tarball and the desktop files to a draft, and then publishes it, one release at a time
  (the publish job's `concurrency` group, queued, never cancelled), marked Latest only when its tag is the highest
  `vX.Y.Z` published, so a re-run of an older tag never points `releases/latest` back at it; a failed listing of the
  releases stops the job. A re-run replaces a draft's desktop files but never a published release's, and never the
  tarball; a published release with only some of the desktop files is refused. The macOS job holds the
  signing secrets (`MAC_CSC_LINK`, `MAC_CSC_KEY_PASSWORD`, `APPLE_API_KEY_P8`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`)
  while electron-builder runs, which it needs; until they are set it signs ad hoc and warns.
- **Local macOS builds** are signed with "NuoCAD Local Signing" where `scripts/macos-local-signing.sh` made it (a
  self-signed certificate in the login keychain, trusted for code signing on that Mac only), else ad hoc. An ad hoc
  signature is new with every build, and macOS asks for the login password before each build reads the app's "NuoCAD
  Safe Storage" key; one identity keeps the keychain's "Always Allow". A `--release` build never uses it.
- **The packaged app** (`scripts/electron-package.ts`): the browser app built with `VITE_EDITION=desktop` (the
  desktop's `licences.txt`, nuocad.com's legal links) and the main process staged with a `package.json` of their own,
  so the npm package's dependencies stay out; the `.wasm` files unpacked; Chromium's licences beside the app's, which
  About links; `.nuocad` files open the app (the system hands the path to the main process, which reads at most
  512 MiB and gives the page the bytes; the page asks before dropping unsaved changes, as Open does). It runs under
  Node (`node --import tsx`): electron-builder starts its helpers with the runtime it runs in, and its icon tool hangs
  under bun.
- Coordinated with the source-offer thread (PR #85) on 2026-12-20: it agreed with the §6(d) reading, the unpacked
  WASM and the merge overlap, and raised Electron's LGPL libraries, the privacy policy and the wording, which the owner
  decided (decisions 5 to 7).

### EL6 in more detail

- **One forwarder, two links.** `src/bridge/relay.ts` keeps the MCP side (sessions, the tool list kept, the tap, the
  subscriptions) and takes a tab as a port: `send(request)`, `end()`, and the answers and events it hands back. The
  bridge's `/v1/tab/*` routes are one source of ports; Electron's IPC is the other. The tab's answering code moves out
  of `src/ui/agent/link.ts` into a function both links call.
- **The window's link.** The preload gives the page `mcp.onRequest`, `mcp.answer` and `mcp.event`; main accepts them
  from the app's main frame only and checks each payload's shape and size. A reload, a crash or a closed window ends the
  link: its waiting calls answer `Unavailable` with side effects unknown at once, not after a timeout.
- **Every request has an upper bound**, including the long calls V7 lets run past 60 s: the leftover of #69's review
  (a tab answer the relay never gets) must not happen here.
- **The credential and the port.** The same client credential file as the bridge (`~/.config/nuocad/bridge-mcp-token`)
  and the same default port, so one `claude mcp add` or `codex mcp add` reaches whichever edition runs; only one can
  listen, and Preferences names who holds the port (the bridge's `/v1/health` answers `nuocad-bridge`) and offers the
  next free one. Preferences shows the client setup commands with the credential, as `nuocad-bridge --mcp-setup`
  prints them.
- **The debug window** is the bridge's page, served by main; Open MCP Debug Window opens it in a window of its own
  (sandboxed, no preload, its origin `http://127.0.0.1:<port>`).
- **Agent parity** holds as in the tab: the tools the agent gets are the tab's, and EL6 adds no design feature.

**Built 2026-12-20**, after #69 reached `main`:

- **The relay** (`src/bridge/relay.ts`) takes a tab as a port: `link(port)` answers a `TabLink` (`answer`, `event`,
  `close`), which the bridge's `/v1/tab/` routes and the desktop's IPC both use. Its `peer` and `noLink` options word
  its refusals for a window ("no NuoCAD window is linked (it is closed, or reloading) …").
- **Every request has an upper bound** (`maxCallMs`, default a batch's hour and 15 minutes), the bridge's too: #69's
  review leftover (a tab answer the relay never gets) is closed for both editions. The page's other half
  (`src/ui/agent/answerer.ts`, which both links call): an answer the link refuses for its size goes back as a short
  error for the same request.
- **The listener** (`src/electron/agentServer.ts`, Node only): Host check, no Origin but the debug window's own,
  `/v1/health` answering `nuocad-desktop`, `/mcp` and `/mcp/status` behind the bridge's client credential
  (`bridge-mcp-token`), the port file `bridge-current.port` (its own port written at the listen and removed when it
  stops, with no bridge's port written back in its place: TODOS.md); a taken port names its holder (`nuocad-bridge` by its
  `/v1/health`) and the next free port of the bridge's range, which Preferences offers. `nuocad-mcp`'s auto mode takes
  the desktop as it takes the bridge.
- **The window's link** (`src/ui/agent/windowLink.ts`, preload `agent`, main.ts's `agent.*` channels): a reload, a
  crash or a closed window ends it, and its calls answer Unavailable, side effects unknown, at once.
- **Preferences › Compute › Agent access** in the desktop: the port, the listener's state, Use Port N, Copy Setup
  Commands (main copies the commands with the credential; the page shows them with `<credential>` in its place, so the
  credential never enters the page), Open MCP Debug Window (a sandboxed window with no preload).
- **The page's Content-Security-Policy** no longer reaches loopback: the window needs no port of its own.
- **Departures from the row as written**, both for the owner to overrule:
  - *No headless runtime while no window is linked* (the row named V10's). design.md "Local MCP in browser and
    Electron" *(Decided 2026-10-15)* says a closed window answers an explicit MCP error, and a design no window shows
    would be one the user never sees; on Windows and Linux the app quits with its window anyway.
  - *Copy Setup Commands in place of showing them with the credential*: the credential stays out of the page, as the
    HF token does since EL3.
- **Checked**: `tests/electron-agent.test.ts` (the listener and the window's link in Node: a call lands, a reload
  settles a running call at once, an answer too large, the bridge's checks, the shared credential and port file, a
  taken port named); `tests/electron.test.ts` (the real window: an agent's sketch lands through Electron's IPC);
  `tests/bridge-long-calls.test.ts` (the upper bound and the too-large answer through the bridge); by hand, Claude Code
  (`claude -p` with the listener as its MCP server) made a sketch in the window and Codex (`codex exec`) read it there.
- **Left**: the debug page still says "bridge" and "tab" where the desktop serves it (`src/bridge/debugPage.ts`).

## Decisions

Taken by the owner on 2026-12-20:

1. **Platforms: macOS on Apple silicon (DMG), Windows x64 (NSIS installer) and Linux x64 (AppImage)**, each built in
   CI on its own runner. Not taken: macOS only, and macOS for Intel too.
2. **Signing: the macOS build is signed and notarized; Windows stays unsigned for now.** It needs the owner's Apple
   Developer ID, its certificate and the notarization credentials as repository secrets; until they are there the
   workflow builds macOS unsigned and says so. SmartScreen warns on Windows' first start. Not taken: nothing signed,
   and Windows signed too.
3. **Updates install in place** (electron-updater from GitHub Releases), on all three platforms: on macOS that works
   because the build is signed (decision 2); on Windows the NSIS updater takes an unsigned build. Not taken: a notice
   with the download link only, and no update check.
4. **The first release ships without the agent link**: EL1 to EL5 as soon as they work, EL6 (agent views V6) in the
   next version. Not taken: waiting for EL6.
5. **Electron's own LGPL libraries get a written offer** in the desktop's `licences.txt` (LGPL 2.1 §6(c)): anyone who
   received the app from GitHub Releases may ask for FFmpeg's and Chromium's complete source at the versions that
   Electron release uses, at no more than the cost of distribution, for at least three years after the last day a
   version with that Electron is offered, by writing to the address nuocad.com's offer names. OCCT and PlaneGCS stay
   with the archives' release (§6(d)). Not taken: the Chromium and FFmpeg source on the release (several GB per
   Electron version), and pointing at upstream only.
6. **The desktop app links nuocad.com's legal notice and privacy policy** (Help and About, opened in the browser), and
   the policy describes the app: the downloads in "Links to GitHub", a section on the desktop app, and from EL5 the
   update checks (GitHub, Inc. in the USA gets the IP address, the version and the system; Art. 6(1)(f) GDPR, giving
   security fixes in time; how to turn them off). Drafted in this branch for the owner to review before the first
   release.
7. **The release build never shows the developer wording.** The build for GitHub Releases (`--release`,
   `VITE_DESKTOP_RELEASE=github`) words what is not ported yet for users, as nuocad.com does (PR #85's
   `VISITOR_WORDING`); a local build keeps the developer wording ("not ported to NuoCAD yet (ledger: …)"). Wired in
   `src/ui/main.tsx`; `scripts/electron-package.ts` refuses a build with the wrong wording, and `scripts/test.sh`'s
   "desktop release build" stage checks both builds.

Also the owner's, the same day: **the newest stable Electron** (above), and **builds come from GitHub Releases, linked
straight from the web app** (the summary).

## Not in this plan

- Document sync with the NuoCAD server and its lease (DOCUMENT-SYNC), in either edition.
- More than one window: one window holds one design, as the browser tab does; EL6 links that window.
- The embedded chat (Pi), which design.md places beside the renderer later.
- A native kernel.
- Store listings (Mac App Store, Microsoft Store, Flathub).
