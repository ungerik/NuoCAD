# NuoCAD Desktop Architecture & Security

NuoCAD's browser edition can model parts, export STEP/STL/3MF, and run parametric sketches inside any modern browser, but browser security boundaries impose three hard limits: a web page cannot listen on a loopback TCP port for local AI agents (Claude Code, Codex), cannot run local subprocesses like AeroSandbox or a local GPU server without a separately installed `nuocad-bridge`, and cannot store API credentials outside browser storage. The Electron desktop edition removes those three limits while keeping a single UI and CAD runtime codebase.

For exact API signatures, IPC channel names, and flags, see the [Desktop Reference](reference.md). For operational recipes, see the [Desktop How-To Guides](howto.md).

## The Problem

A browser CAD app that integrates with local AI agents and local compute faces an awkward split:
- Users who want Claude Code or Codex to edit their live design must install and run `nuocad-bridge`, pair the browser tab with a one-time code, and approve browser local-network permissions.
- Cloud compute credentials (such as a Hugging Face token for Vectorize) live in browser `localStorage`, accessible to any script executing in the page's origin.
- Forking the UI or porting the CAD kernel to native code would double maintenance across two frontends or require compiling and signing OpenCascade native shared libraries for every OS and CPU architecture.

## The Approach

The desktop edition ships the exact same built browser app (`dist/app`) inside a single sandboxed Electron window. Nothing in `src/ui/` forks into a separate desktop UI: the page discovers desktop capabilities solely through `window.nuocadDesktop`, a narrow preload bridge defined in `src/electron/api.ts`.

```text
  MCP Client (Claude Code, Codex)          MCP Debug Window
         │ Streamable HTTP + Bearer               │ /debug (sandboxed, no preload)
         ▼                                        ▼
  ┌─────────────────── Main Process (Node) ── src/electron/main.ts ───────────────────┐
  │                                                                                   │
  │  app://nuocad/ ──► dist/app (appFiles.ts: jailed path mapping + strict CSP)       │
  │  Window guards ──► blocks external navigation/webviews, links → user's browser    │
  │  Design links  ──► nuocad:// to the renderer, HTTPS downloads in main            │
  │  Storage       ──► browser sign-in, token renewal and saved credentials          │
  │  ComputeHost   ──► HF Endpoint / Space (net.fetch + safeStorage keychain)         │
  │                    "This computer" (bridge.json adapters, process-tree cleanup)   │
  │  MCP Listener  ──► 127.0.0.1:<port> (/mcp, /mcp/status, /v1/health, /debug)       │
  │  Updates       ──► electron-updater on GitHub Releases (install / notify / off)   │
  └───────────────────────────────────────┬───────────────────────────────────────────┘
                                          │
                 Preload (preload.cjs): contextBridge → window.nuocadDesktop
                 Fixed channels only · sender frame + payload validated in main
                                          │
                                          ▼
  ┌─────────────────── Renderer (Sandboxed Chromium) ── src/ui/ ──────────────────────┐
  │  Identical browser UI + CAD runtime Module Worker (OCCT + sketch solver WASM)     │
  │  Agent link (windowLink.ts → answerer.ts → mcp/dispatch.ts) over IPC              │
  │  Calls named storage services with credentials from main (CSP connect-src)        │
  │  Main keeps the saved compute token and the MCP client bearer credential          │
  └───────────────────────────────────────────────────────────────────────────────────┘
```

### Why a Custom `app://nuocad/` Origin Instead of `file://`

Loading `index.html` over `file://` gives the page an opaque (`null`) origin, which breaks or weakens `localStorage` persistence, module workers, streaming WASM compilation, and File System Access handles. Registering `app://nuocad/` as a standard, secure scheme gives the renderer a stable, isolated origin backed by Electron's `userData` directory while `appFile()` jails every request strictly inside `dist/app/`.

### How Design Links Reach the Window

The packaged app registers `nuocad://` with the operating system. The main process queues incoming links with
files until the window is ready. It passes the link as text to the same reader as **File › Open Link…**. The
window stays on `app://nuocad/`, so the usual checks for unsaved work apply.

For a design link the renderer asks for permission once per host per visit, except for
GitHub's file server, then calls `fetchDesign`. The main process checks that each destination is a public HTTPS
address and connects to the address it checked. It follows redirects only within the agreed host. This keeps
the renderer's network policy intact and prevents a design link from reading local files or the local network.

### Why Compute and Secrets Live in the Main Process

Moving `ComputeHost` into the main process (`src/electron/compute.ts`) keeps compute requests and the saved compute token together.
1. **The saved compute token stays in main.** The Hugging Face token is sent across IPC once when the user clicks **Keep** and is never returned to the page. Main stores it encrypted via Electron's `safeStorage` (or an owner-only `0600` file where no OS keychain exists; on Linux, Chromium's `basic_text` fallback is deliberately treated as *no keychain* because its key is compiled into Chromium).
2. **Destination-pinned tokens.** Because the renderer (or an agent interacting with Preferences via the `ui` tool) controls the provider URL field, a naive main process could be tricked into sending the stored HF token to an arbitrary third-party server or a malicious Hugging Face Space. `tokenFor()` restricts the token to `*.huggingface.co`, the built-in default Space, or the single origin active when the user clicked **Keep**, over HTTPS only (or loopback HTTP). Changing to a different endpoint requires **Forget Token** and re-saving.
3. **A renderer CSP that names its hosts.** Because cloud compute runs in main and local agents reach the window over IPC, the renderer's `Content-Security-Policy` allows no `127.0.0.1`/`localhost` connection, and `https:` only to the storage services the page saves designs to and opens them from (`STORAGE_HOSTS`, `src/electron/appFiles.ts`). An S3-compatible server at an address of its own is out of the desktop app's reach.

### Why Signing In Runs in the Main Process

Dropbox, OneDrive and Google Drive send the user back to an address when they signed in. For the desktop app that is `http://localhost:47615/oauth/callback`: `src/electron/cloudSignIn.ts` opens the service's page in the user's own browser (where they can see whose page it is) and listens on that port only while a sign-in waits. The main process also trades the code for tokens and renews them, since Microsoft gives a desktop app tokens only for requests without a web origin, and GitHub's token endpoint answers no page at all. GitHub needs no listener: the user types a code the app shows into GitHub's page. The tokens go to the page, which calls the storage services, and are kept as every storage credential is (`src/electron/secrets.ts`).

The desktop app remembers storage credentials by default. It reads them back into the renderer at startup because
the renderer calls the storage services. Main encrypts `storage-secrets.json` with the system keychain when available.
Otherwise the app warns that the file is unencrypted and readable only by the user's account. If decryption fails
and new credentials need saving, main sets the old ones aside in `storage-secrets-unread.json`. On recovery it
keeps newer sign-ins and skips services disconnected since. A file that can't even be opened is renamed
(`storage-secrets-unopened-<id>.json`) and restored the same way. Turning off Remember clears all of them.

### Why Electron Fuses Are Locked Down

An OS keychain trusts the *application binary*. Without Electron fuses, any local script running under the user's account could launch `NuoCAD` with `ELECTRON_RUN_AS_NODE=1`, `NODE_OPTIONS`, or `--inspect`, execute arbitrary code inside the trusted app identity, and decrypt `compute-token.json` without triggering a keychain prompt. Flipping `runAsNode`, `enableNodeOptionsEnvironmentVariable`, and `enableNodeCliInspectArguments` to `false` and enabling `onlyLoadAppFromAsar` + `enableEmbeddedAsarIntegrityValidation` closes that path in packaged builds.

### Why One Relay Serves Both Browser and Desktop

Instead of inventing a desktop-only control API over IPC, the main process embeds the exact same `createRelay` forwarder that `nuocad-bridge` uses (`src/bridge/relay.ts`). The relay abstracts the peer behind a `TabPort` interface:
- In the browser edition, `/v1/tab/*` HTTP/SSE routes supply the port.
- In the desktop edition, Electron IPC (`windowLink.ts`) supplies the port.

Both editions run the exact same tool implementation (`src/mcp/dispatch.ts`) and answerer (`src/ui/agent/answerer.ts`). Long-running call handling (`pending`, `cancel`, `running`, `Busy`), the `ui` and `user` tools, the MCP Debug Window, port discovery (`bridge-current.port`), and the shared client credential (`bridge-mcp-token`) work identically across both editions. Every forwarded request carries an upper timeout bound (`maxCallMs`), and any window close, reload, or renderer crash immediately settles in-flight calls as `Unavailable` (`sideEffects: "unknown"`).

### Why the Desktop App Has No Headless Runtime

When `nuocad-bridge` runs with no browser tab open, it can fall back to a headless design of its own. The desktop app deliberately does **not** do this: when no window is linked (closed or reloading), its MCP listener returns an explicit `Unavailable` error while still answering `tools/list` from `mcp-tools.json`. A design that no window displays would be invisible to the desktop user, and on Windows and Linux the application exits when its window closes anyway.

### Why Local macOS Builds Use a Self-Signed Identity

macOS binds keychain access ("NuoCAD Safe Storage") to the app's code-signing identity. Every ad hoc build produces a different cryptographic identity, so macOS prompts for the login password on every rebuild. Two complementary choices keep local development frictionless:
1. **Lazy keychain access:** `createDesktopCompute()` never touches `safeStorage` until a token is actually read or saved, so fresh profiles and automated tests never trigger a keychain prompt.
2. **Stable local identity:** `scripts/macos-local-signing.sh` creates a local-only self-signed certificate (`NuoCAD Local Signing`) in the login keychain so local `package:desktop --mac` builds keep one identity and a single **Always Allow** persists across rebuilds. Release builds (`--release`) never use it.

### Packaging, Updates, and LGPL 2.1 Compliance

- **Unpacked WASM:** The `.wasm` files of NuoCAD's kernel module, which has OpenCascade inside, and of the sketch solver are unpacked outside `app.asar` (`asarUnpack: ["app/assets/*.wasm"]`) so users can inspect or swap the LGPL library OpenCascade (LGPL 2.1 §6(b)).
- **Two-part LGPL source compliance:** OCCT's source archives live in the repository's `kernel-<name>` (the kernel module's) and `lgpl-sources-<hash>` GitHub releases beside the desktop downloads (LGPL 2.1 §6(d)), verified public by `.github/workflows/publish.yml` before the version is published, to which `.github/workflows/desktop.yml` then adds the desktop files. Electron's own LGPL components (FFmpeg and Blink's WebKit/KHTML files) are covered by a 3-year written offer in the desktop build's `licences.txt` (LGPL 2.1 §6(c)) rather than attaching multi-gigabyte Chromium/FFmpeg tarballs to every release.
- **Privacy-respecting updates:** `createUpdates()` clears `electron-updater`'s `x-user-staging-id` header so update checks do not send a persistent per-install identifier to GitHub. **Restart to Update** closes the window *before* invoking `quitAndInstall()` so Electron's unsaved-changes confirmation runs before the installer terminates the process.

## Trade-Offs

| Choice | What We Gained | What We Gave Up |
|---|---|---|
| Same browser UI + WASM kernel in Electron | One codebase, identical CAD behavior, no native OCCT builds to cross-compile or sign | Larger binary (~100+ MB Chromium/Electron runtime) and WASM memory/speed ceiling vs native C++ |
| `asarUnpack` for `.wasm` files | Users can relink/swap LGPL WASM libraries | Swapping `.wasm` inside a signed macOS app invalidates its signature until the user re-signs ad hoc |
| Shared `bridge-mcp-token` and `bridge-current.port` | One `claude mcp add` / `codex mcp add` reaches whichever edition runs | Only one of `nuocad-desktop` or `nuocad-bridge` can bind port `8765` at a time; stopping the desktop listener removes its port without restoring a bridge's port (to avoid trusting an unauthenticated port holder) |
| No headless design in desktop listener | Matches `design.md` decision; users never lose track of hidden agent edits | Agents must wait for an open window with Agent access enabled |
| Linux AppImage packaging | Single portable binary across distributions, supports in-place `electron-updater` | `electron-builder` and Ubuntu 24.04 AppArmor often launch AppImages with `--no-sandbox`, weakening Chromium's renderer sandbox on Linux |
| Unsigned Windows builds (for now) | Zero release blocker for Windows x64; NSIS updater still installs in place | Windows SmartScreen displays a first-run warning |

## Alternatives Considered

- **Running `nuocadTools` directly in the Electron main process over `MessageChannelMain`** (the pattern in `docs/plans/2026-11-22-mcp-library.md` and `docs/library.md`): rejected for NuoCAD's own desktop edition because the view and UI tools (`screenshot`, `view`, `ui`, `user`) need access to the renderer's UI thread (Three.js canvas, user camera, selection, input, and the agent-ask card). That architecture remains supported for embedding host apps like Wingwright Studio.
- **Building a native Rust/C++ desktop shell or native OCCT kernel:** rejected (`docs/plans/2026-11-21-remote-runtime-findings.md`) because the browser's V8 WASM timings are already fast enough and native kernels add heavy cross-platform build, ABI, and signing overhead.
- **Bundling Chromium/FFmpeg source tarballs into every GitHub Release:** rejected in favor of an LGPL 2.1 §6(c) written offer (decision 5 in `docs/plans/2026-12-20-electron-edition.md`) to avoid shipping several gigabytes of source per Electron bump.
- **Showing the live MCP credential in Preferences:** rejected in favor of **Copy Setup Commands** copying the live credential straight to the clipboard from main while displaying `<credential>` in the renderer, keeping all credentials out of the page's DOM and memory.

## Related

- [Desktop Reference](reference.md)
- [Desktop How-To Guides](howto.md)
- [Getting Started Tutorial](tutorial.md)
- [Desktop Edition Plan](../plans/2026-12-20-electron-edition.md)
- [Compute & Local Bridge](../compute-bridge.md)
