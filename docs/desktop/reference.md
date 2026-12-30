# NuoCAD Desktop Reference

Technical specification for NuoCAD's Electron desktop edition (`src/electron/`, `scripts/electron-package.ts`, `.github/workflows/release.yml`). It wraps the same browser CAD application (`dist/app`) in a sandboxed Electron window with a main-process compute host, a local MCP listener, automatic updates, and `.nuocad` file associations.

For conceptual background and security trade-offs, see the [Desktop Architecture & Security Explanation](explanation.md). For step-by-step tasks, see the [Desktop How-To Guides](howto.md) or the [Getting Started Tutorial](tutorial.md).

## Platforms and Release Assets

The release workflow (`.github/workflows/release.yml`) builds one installer per platform on GitHub-hosted runners and publishes version-free asset names to GitHub Releases so `https://github.com/ungerik/NuoCAD/releases/latest/download/<asset>` always resolves to the newest release (`src/ui/desktop.ts`).

| Platform | Architecture | Installer / Package | Update Assets | Runner | Signing |
|---|---|---|---|---|---|
| macOS | `arm64` (Apple silicon) | `NuoCAD-mac-arm64.dmg` | `NuoCAD-mac-arm64.zip`, `latest-mac.yml` | `macos-15` | Developer ID + hardened runtime + notarization when Apple secrets are set; ad hoc otherwise |
| Windows | `x64` | `NuoCAD-win-x64.exe` (NSIS, one-click, per-user) | `NuoCAD-win-x64.exe.blockmap`, `latest.yml` | `windows-latest` | Unsigned |
| Linux | `x64` | `NuoCAD-linux-x64.AppImage` | `latest-linux.yml` | `ubuntu-latest` | Unsigned |

- **App ID:** `com.nuocad.app` (`scripts/electron-package.ts`)
- **Electron version:** pinned exactly in `package.json` `devDependencies.electron` (`45.8.2`)
- **File association:** `.nuocad` (`application/x-nuocad`, role `Editor`)
- **Design links** use `nuocad://open#…` in the packaged app, with the same [sources and options](../design-links.md) as the web address.
- **ASAR packaging:** `asar: true` with `asarUnpack: ["app/assets/*.wasm"]` so the WebAssembly files of the kernels and the sketch solver stay unpacked beside `app.asar`
- **Maximum opened file size:** `MAX_OPEN_BYTES = 536870912` (512 MiB, `src/electron/api.ts`), matching `src/project/container.ts` `MAX_TOTAL_BYTES`

## Scripts and CLI Flags

### npm / Bun Scripts (`package.json`)

| Command | Action |
|---|---|
| `bun run build:electron` | Builds `dist/app` (`vite build` with `VITE_EDITION=desktop`), `dist/electron/main.js` (ESM), and `dist/electron/preload.cjs` (CommonJS) |
| `bun run electron` | Runs `bun run build:electron` and launches `electron dist/electron/main.js` |
| `bun run electron:dev` | Builds main + preload, starts Vite's dev server, and opens Electron against it via `NUOCAD_DEV_URL` (`scripts/electron-dev.ts`) |
| `bun run package:desktop [flags]` | Runs `node --import tsx scripts/electron-package.ts` to stage `dist/desktop-app/` and build packages in `dist/desktop/` |
| `scripts/macos-local-signing.sh [flag]` | Manages the local self-signed macOS code-signing identity (`NuoCAD Local Signing`) in the login keychain |

### `package:desktop` Flags (`scripts/electron-package.ts`)

| Flag | Default | Effect |
|---|---|---|
| `--mac`, `--win`, `--linux` | Current host OS (`darwin` → `--mac`, `win32` → `--win`, else `--linux`) | Target platform (at most one per invocation) |
| `--dir` | Off | Builds the unpacked application directory in `dist/desktop/` without creating an installer |
| `--release` | Off | Sets `VITE_DESKTOP_RELEASE=github` (visitor wording for unported features instead of developer ledger wording) and enables release update checks (`electron/build.json`); never uses `NuoCAD Local Signing` |
| `-h`, `--help` | — | Prints usage and exits `0` |

Exit codes: `0` success, `1` build or verification failed, `2` invalid arguments.

### `scripts/macos-local-signing.sh` Flags

| Flag | Effect |
|---|---|
| *(none)* | Creates a 10-year RSA-2048 leaf certificate (`CN=NuoCAD Local Signing`, `extendedKeyUsage=codeSigning`), imports it into `~/Library/Keychains/login.keychain-db`, and marks it trusted for code signing |
| `--check` | Prints whether `NuoCAD Local Signing` is present and trusted; exits `0` if found, `1` if absent |
| `--remove` | Removes the trust setting and deletes all matching identities from the login keychain |
| `-h`, `--help` | Prints usage and exits `0` |

Exit codes: `0` success, `1` check failed or trust cancelled, `2` usage error, `3` non-macOS or missing `security`/`openssl`.

### Main Process Arguments (`dist/electron/main.js`)

| Argument | Effect |
|---|---|
| `<file>.nuocad ...` | Opens the given file paths in the window. macOS also delivers paths via `open-file`. `designPaths` ignores flags and `nuocad://` links, even links ending in `.nuocad`. |
| `nuocad://open#…` | `designLinks` in `src/electron/appFiles.ts` takes `nuocad://` arguments up to 2,097,152 characters at startup or from a second instance. macOS also delivers links via `open-url`. The app queues files first, then links from the same argument list. |
| `--smoke` | Runs the smoke driver (`src/electron/smoke.ts`): uses a fresh temporary `userData` directory, skips single-instance locking and update checks, waits up to 60 s for the CAD runtime to load, OpenCascade included, prints `smoke: apis {...}` and `smoke: ready`, and exits `0` (or `1` on failure/timeout). |

## Environment Variables

### Runtime Variables

| Variable | Scope | Default | Effect |
|---|---|---|---|
| `NUOCAD_DEV_URL` | Unpackaged app only | unset | Dev server URL loaded instead of `app://nuocad/index.html` (`bun run electron:dev`). Ignored when `app.isPackaged` is `true`. |
| `NUOCAD_KERNEL` | Every build | unset | `replicad` runs designs on the kernel NuoCAD had up to 0.18, to compare a result, until step KM4 of the kernel plan (removing replicad). |
| `XDG_CONFIG_HOME` | Main process | `~/.config` | Base directory for shared state (`$XDG_CONFIG_HOME/nuocad/bridge.json`, `bridge-mcp-token`, `bridge-current.port`). |
| `NUOCAD_SMOKE_AGENT_PORT` | `--smoke` only | unset | Turns on Agent access on the given loopback port, reloads the window, prints `smoke: agent ready`, and keeps running until terminated. |
| `APPIMAGE` | Linux AppImage | set by AppImage runtime | Used by `relaunchOptions` (`src/electron/appFiles.ts`) so relaunching after quit starts the AppImage file rather than its temporary mount path. |

### Build, Packaging, and Release Variables

| Variable | Where Used | Effect |
|---|---|---|
| `VITE_EDITION=desktop` | `scripts/electron-package.ts`, `bun run build:electron`, `vite.config.ts`, `src/ui/main.tsx` | Produces desktop `licences.txt` (app wording, Electron licence, LGPL 2.1 §6(c) written offer for FFmpeg/Chromium) and enables online legal links to `https://nuocad.com/`. Leaves out of `index.html` the inline script that draws the first frame in the light theme: the app's Content-Security-Policy allows no inline script. |
| `VITE_DESKTOP_RELEASE=github` | `scripts/electron-package.ts --release`, `src/ui/main.tsx` | Bundles visitor wording (`src/ui/unportedVisitor.ts`) instead of developer ledger wording (`ledger: not_started`). |
| `CSC_LINK`, `CSC_KEY_PASSWORD` | `scripts/electron-package.ts` (macOS) | Base64-encoded Developer ID `.p12` certificate and password. When set, enables `hardenedRuntime: true`, `forceCodeSigning: true`, notarization, and `"install"` update mode. Empty strings are stripped. |
| `APPLE_API_KEY`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` | `scripts/electron-package.ts` (macOS) | App Store Connect API `.p8` key file path, Key ID, and Issuer ID for notarization. |
| `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` | `scripts/electron-package.ts` (macOS) | Alternative Apple ID notarization credentials. |
| `MAC_CSC_LINK`, `MAC_CSC_KEY_PASSWORD`, `APPLE_API_KEY_P8`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` | `.github/workflows/release.yml` | GitHub repository secrets mapped onto the macOS packaging job when a version is published. |
| `NUOCAD_GOOGLE_DESKTOP_SECRET` | `vite.electron.config.ts` | Client secret of NuoCAD's "Desktop app" client at Google, compiled into `main.js`; without it the app has no Google Drive sign-in. From the environment, `.env.local`, or for a published version the repository secret of the same name. |

## Origin, Security Policy, Permissions, and Fuses

### Custom Scheme (`app://nuocad/`)

Registered as a privileged scheme before `app.whenReady()` (`src/electron/main.ts`, `src/electron/appFiles.ts`):
- Privileges: `standard: true`, `secure: true`, `supportFetchAPI: true`, `codeCache: true`, `stream: true`.
- URLs resolve strictly inside `dist/app/` (`appFile`). Any other scheme/host, encoded slash (`%2f`, `%5c`), NUL byte (`%00`), invalid percent encoding, or path escaping `dist/app/` returns `404`.
- Files are served with `Cache-Control: no-cache`, `X-Content-Type-Options: nosniff`, and exact MIME types (`.wasm` as `application/wasm`, `.nuocad` as `application/zip`).

### Content-Security-Policy (`src/electron/appFiles.ts`)

Sent on every `.html` response from `app://nuocad/`:

```text
default-src 'self';
script-src 'self' 'wasm-unsafe-eval';
style-src 'self' 'unsafe-inline';
img-src 'self' data: blob:;
media-src 'self' data: blob:;
font-src 'self' data:;
worker-src 'self' blob:;
connect-src 'self' data: blob: <the storage services: STORAGE_HOSTS>;
object-src 'none';
base-uri 'none';
form-action 'none';
frame-src 'none';
frame-ancestors 'none'
```

### Storage hosts

`STORAGE_HOSTS` are GitHub's API, Dropbox's two, Google's, Microsoft Graph with OneDrive's file hosts, and the hosts of Amazon S3, Cloudflare R2, Backblaze B2, DigitalOcean Spaces and Wasabi. The desktop app cannot connect to a custom S3 endpoint outside that list.

### Storage Sign-In (`src/electron/cloudSignIn.ts`)

- **Port:** `47615` on `127.0.0.1` and `::1`, open only while a Dropbox, OneDrive or Google Drive sign-in waits (at most 10 minutes). The port is registered at the services, so it is fixed: while another program holds it, signing in says so.
- **Answers:** `GET /oauth/callback` with the `state` of the sign-in that waits; anything else gets `400` or `404` and changes nothing.
- **Google Drive** needs a build with `NUOCAD_GOOGLE_DESKTOP_SECRET`, from the environment or `.env.local` in the repository's root (`vite.electron.config.ts`): Google wants the desktop client's secret with each request for tokens. It is compiled into `main.js`; the page learns only whether there is one (`cloud.googleDrive`). Without it the dialogs ask for an access token.
- **GitHub** uses a code shown in the app and needs no port. With sign-in, create repositories on GitHub and grant access there. Creating one in the Save dialog requires a personal access token.

### Window Guards and Permissions (`src/electron/main.ts`)

- **WebPreferences:** `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, `nodeIntegrationInWorker: false`, `webSecurity: true`, `spellcheck: false`, `preload: preload.cjs`.
- **Navigation & popups:** `will-navigate` and `will-redirect` block all origins outside `app://nuocad/` (plus `NUOCAD_DEV_URL` unpackaged). `will-attach-webview` is always cancelled. External `http:`, `https:`, and `mailto:` links open via `shell.openExternal`. Only `app://nuocad/*.txt` and `app://nuocad/LICENSES.chromium.html` may open in a child window (sandboxed, `javascript: false`, no preload).
- **Permissions allowlist:** `media` (audio only — video requests are denied), `clipboard-sanitized-write`, `fileSystem`, `fullscreen`, granted only to the main app window's origin. All other permissions are denied.
- **IPC sender check (`fromApp`):** Every IPC handler verifies `e.sender === win.webContents`, `e.senderFrame === win.webContents.mainFrame`, and `isAppUrl(frame.url, devOrigin)`.

### Electron Fuses (`scripts/electron-package.ts`)

| Fuse | Value | Effect |
|---|---|---|
| `runAsNode` | `false` | Disables `ELECTRON_RUN_AS_NODE` |
| `enableNodeOptionsEnvironmentVariable` | `false` | Disables `NODE_OPTIONS` |
| `enableNodeCliInspectArguments` | `false` | Disables `--inspect` / `--inspect-brk` |
| `enableEmbeddedAsarIntegrityValidation` | `true` | Verifies `app.asar` hash (macOS and Windows) |
| `onlyLoadAppFromAsar` | `true` | Refuses to load app code from outside `app.asar` |
| `resetAdHocDarwinSignature` | `!signed && !localSigning` | Re-signs ad hoc macOS binaries after fuse flipping |

### macOS Hardened Runtime Entitlements (`src/electron/resources/entitlements.mac.plist`)

- `com.apple.security.cs.allow-jit` (`true`) — V8 JS and OCCT and sketch solver WASM JIT compilation
- `com.apple.security.device.audio-input` (`true`) — Microphone recording for voice notes

## Preload API (`window.nuocadDesktop`)

Defined in `src/electron/api.ts` and exposed via `contextBridge.exposeInMainWorld("nuocadDesktop", api)` in `src/electron/preload.ts`. Absent in the browser edition (`desktop()` in `src/ui/desktop.ts` returns `null`).

### Top-Level `DesktopApi`

| Property / Method | Type / Signature | Constraints & Behavior |
|---|---|---|
| `edition` | `"desktop"` | Constant marker checked by `src/ui/desktop.ts` |
| `version` | `string` | App version, compiled in from the `VERSION` file (`src/version.ts`) |
| `platform` | `string` | `process.platform` (`"darwin"`, `"win32"`, or `"linux"`) |
| `ready(problem)` | `(problem: string \| null) => void` | Sent once, when the CAD runtime has loaded, OpenCascade included, or did not start (`problem` says why, truncated to 2000 chars). Releases queued files and design links. |
| `document(name, edited)` | `(name: string, edited: boolean) => void` | Updates window title (`name` truncated to `MAX_TITLE = 200` chars) and macOS document-edited dot (or `• ` prefix on Windows/Linux). |
| `quit()` | `() => void` | Quits the app (the page's `NuoCAD › Quit NuoCAD`), as the native menu's Quit does; a design with unsaved changes asks first. |
| `onOpenFile(open)` | `(open: (file: GivenFile) => void) => void` | Registers callback for `{ name: string, bytes: Uint8Array }` designs opened from the OS. |
| `onOpenLink(open)` | `(open: (link: string) => void) => void` | Registers the callback for `nuocad://` links before the page calls `ready`. |
| `fetchDesign(url)` | `(url: string) => Promise<{ bytes: Uint8Array } \| { error: string }>` | The main process loads a file from a public HTTPS address on port 443. It allows up to 64 MiB, 30 seconds and five redirects within the same host. |
| `secrets?` | `DesktopSecrets` | Read or replace remembered storage credentials |
| `cloud?` | `DesktopCloud` | Sign in to storage services and renew tokens |
| `compute` | `DesktopCompute` | Main-process compute host interface |
| `updates` | `DesktopUpdates` | Main-process updater interface |
| `agent` | `DesktopAgent` | Main-process MCP listener & relay link interface |

### Storage credentials and sign-in

Both properties are optional for older preloads. The renderer uses the credentials to call the storage services.

| Property / Method | Type / Signature | Behavior |
|---|---|---|
| `secrets.load()` | `Promise<SecretsRead>` | Returns `{ text, encrypted?, problem? }`. Check `problem` when `text` is null. |
| `secrets.save(text)` | `(text: string \| null) => Promise<SecretsState>` | Keeps up to 64 KiB. Pass null to forget everything including credentials set aside. Returns `{ kept, encrypted, problem? }`. |
| `cloud.googleDrive` | `boolean` | Whether this build supports Google Drive sign-in |
| `cloud.signIn(provider, onCode?)` | `(provider: SignInProvider, onCode?: (userCode: string) => void) => Promise<SignInAnswer>` | Opens the user's browser. The callback receives GitHub's code. |
| `cloud.cancel()` | `void` | Stops the pending sign-in |
| `cloud.refresh(provider, refreshToken)` | `(provider: SignInProvider, refreshToken: string) => Promise<SignInAnswer>` | Renews a sign-in |

`SignInProvider` is `dropbox`, `onedrive`, `gdrive` or `github`.
`SignInAnswer` carries `{ ok: true, tokens }` or `{ ok: false, code, message }`.

### `DesktopCompute` (`window.nuocadDesktop.compute`)

| Method | Signature | Behavior & Constraints |
|---|---|---|
| `configure(config)` | `(config: DesktopComputeConfig) => void` | `provider`: `"none" \| "hfEndpoint" \| "hfSpace" \| "local"`; string fields max 4096 chars. Never carries a token. |
| `setToken(token)` | `(token: string \| null) => Promise<TokenState>` | Stores (trimmed, max 512 chars) or deletes (`null` / empty) the HF token, pinned to the currently configured non-HF origin. Serialized in FIFO order. |
| `tokenState()` | `() => Promise<TokenState>` | Returns `{ hasToken, encrypted, problem? }`. Never touches the OS keychain when no token file exists. |
| `run(job, task, onProgress, provider?)` | `(job: string, task: unknown, onProgress: (p: Progress) => void, provider?: string) => Promise<JobAnswer>` | `job` max 100 chars, unique while running. `task.kind` must be `svg.vectorize` (PNG `Uint8Array`, 8 B–48 MiB, optional numeric `temperature`/`maxTokens`) or `aero.*` (JSON ≤ 48 MiB). Refuses if `provider` mismatches current config. |
| `cancel(job)` | `(job: string) => void` | Aborts the job's `AbortController` and stops its subprocess tree (`SIGTERM`, then `SIGKILL` after 2 s; `taskkill` on Windows). |
| `check()` | `() => Promise<JobAnswer>` | Runs health check against configured provider or lists local `bridge.json` adapters (30 s timeout for cloud providers). |

### `DesktopUpdates` (`window.nuocadDesktop.updates`)

| Method | Signature | Behavior |
|---|---|---|
| `state()` | `() => Promise<UpdateState>` | Returns `{ mode: "install" \| "notify" \| "off", auto: boolean, phase, version?, percent?, message? }`. |
| `onState(listener)` | `(listener: (state: UpdateState) => void) => void` | Fires on every `UpdateState` transition (`idle`, `checking`, `none`, `available`, `downloading`, `ready`, `error`). |
| `setAuto(auto)` | `(auto: boolean) => void` | Enables/disables automatic checks (first check 10 s after startup, then every 24 h). |
| `check()` | `() => Promise<UpdateState>` | Manual check (`Help › Check for Updates`). Deduplicated while in flight; no-op when `phase === "ready"`. |
| `install()` | `() => void` | Sets `installOnClose` and closes the window (prompting on unsaved changes first); calls `quitAndInstall()` only after the window closes. |

### `DesktopAgent` (`window.nuocadDesktop.agent`)

| Method | Signature | Behavior |
|---|---|---|
| `configure(c)` | `(c: { on: boolean; port: number }) => Promise<AgentServerState>` | Starts/restarts/stops the loopback MCP HTTP server on `127.0.0.1:<port>` (default `8765`, valid port range checked by `isValidPort`). Serialized in FIFO order. |
| `onState(listener)` | `(listener: (state: AgentServerState) => void) => void` | Emits `off`, `starting`, `listening` (`port`, `linked`, `sessions`), `taken` (`port`, `holder`, `free`), or `failed`. |
| `link(down)` | `(down: (m: AgentDown) => void) => void` | Links the window to the relay (`AgentDown` events: `hello`, `request`, `refused`, `unlinked`, `ended`). |
| `unlink()` | `() => void` | Unlinks the window; pending calls settle immediately with `Unavailable`. |
| `answer(body)` | `(body: unknown) => Promise<AgentDelivered>` | Sends a tool/resource reply to the relay (`MAX_ANSWER_BYTES = 48 MiB`). Returns `{ kind: "ok" \| "gone" \| "too_large" \| "failed" }`. |
| `event(changed)` | `(changed: "revision" \| "commands" \| "selection" \| "user") => void` | Notifies subscribed MCP clients that resources or tools changed. |
| `openDebugWindow()` | `() => Promise<string \| null>` | Opens a sandboxed `NuoCAD MCP Debug` BrowserWindow (no preload) on a one-time `/debug#code=...` link, or returns an error string. |
| `setup()` | `() => Promise<string \| null>` | Copies full Claude Code / Codex MCP setup commands (with live token) to clipboard and returns a redacted preview with `<credential>`. |

### IPC Channels (`CHANNELS` in `src/electron/api.ts`)

| Channel | Direction | Purpose |
|---|---|---|
| `nuocad:ready` | renderer → main | Runtime loaded, OpenCascade included (or startup error) |
| `nuocad:document` | renderer → main | Design name and unsaved flag for window title |
| `nuocad:quit` | renderer → main | Quit the app; unsaved changes ask first |
| `nuocad:open-file` | main → renderer | Deliver `.nuocad` file opened by OS |
| `nuocad:open-link` | main → renderer | Deliver a `nuocad://` design link from the OS |
| `nuocad:fetch-design` | renderer ⇄ main | Request a design by HTTPS address and return its bytes or an error |
| `nuocad:secrets.load` | renderer ⇄ main | Read remembered storage credentials |
| `nuocad:secrets.save` | renderer ⇄ main | Keep or forget storage credentials |
| `nuocad:cloud.sign-in` | renderer ⇄ main | Start sign-in and return tokens or an error |
| `nuocad:cloud.code` | main → renderer | Show the GitHub device code |
| `nuocad:cloud.cancel` | renderer → main | Cancel sign-in |
| `nuocad:cloud.refresh` | renderer ⇄ main | Renew tokens |
| `nuocad:compute.config` | renderer → main | Provider settings (excluding tokens) |
| `nuocad:compute.token` | renderer ⇄ main | Store or delete HF token |
| `nuocad:compute.token-state` | renderer ⇄ main | Query token presence and encryption backend |
| `nuocad:compute.run` | renderer ⇄ main | Execute compute task |
| `nuocad:compute.progress` | main → renderer | Stream job progress updates |
| `nuocad:compute.cancel` | renderer → main | Cancel running compute job |
| `nuocad:compute.check` | renderer ⇄ main | Test compute provider connection |
| `nuocad:updates.state` | main → renderer | Push `UpdateState` changes |
| `nuocad:updates.get` | renderer ⇄ main | Fetch current `UpdateState` |
| `nuocad:updates.auto` | renderer → main | Toggle automatic update checks |
| `nuocad:updates.check` | renderer ⇄ main | Run manual update check |
| `nuocad:updates.install` | renderer → main | Close window and install downloaded update |
| `nuocad:agent.configure` | renderer ⇄ main | Start/stop/rebind MCP listener |
| `nuocad:agent.state` | main → renderer | Push `AgentServerState` changes |
| `nuocad:agent.link` | renderer → main | Link or unlink window from relay |
| `nuocad:agent.down` | main → renderer | Forward relay messages to window |
| `nuocad:agent.answer` | renderer ⇄ main | Deliver window's MCP reply to relay |
| `nuocad:agent.event` | renderer → main | Notify relay of revision/commands/selection/user change |
| `nuocad:agent.debug` | renderer ⇄ main | Open MCP debug BrowserWindow |
| `nuocad:agent.setup` | renderer ⇄ main | Copy setup commands and return redacted text |

## Local MCP Listener HTTP API (`src/electron/agentServer.ts`)

Listens on `127.0.0.1:<port>` only (default `8765`, port probe range `BRIDGE_PORT_RANGE = 10`). Every request must carry `Host: 127.0.0.1:<port>` or `Host: localhost:<port>`. Requests with an `Origin` header are rejected (`403`), except `/debug/*` from the debug window's own origin.

| Route | Auth | Response |
|---|---|---|
| `GET /v1/health` | None | `200 { ok: true, name: "nuocad-desktop", version }` |
| `GET /mcp/status` | `Authorization: Bearer <token>` | `200 { name: "nuocad-desktop", linked, sessions }` |
| `GET/POST/DELETE /mcp` | `Authorization: Bearer <token>` | MCP Streamable HTTP endpoint (forwards to linked window; returns `Unavailable` when no window is linked). The listener answers the live 3D view's page, `ui://nuocad/viewer.html`, itself, with or without a window. |
| `GET /debug`, `/debug/*` | One-time fragment code → debug token | MCP Debug Window UI, SSE call stream, call/picture inspection, Look, transcript/calls-file export |

## On-Disk State and Configuration Files

| File | Default Location | Mode | Purpose |
|---|---|---|---|
| `compute-token.json` | `<userData>/compute-token.json` | `0600` | Stores `{ encrypted, data, for? }`: HF token encrypted via `safeStorage` (or plaintext owner-only when no OS keychain is available) and optional pinned origin. |
| `storage-secrets.json` | `<userData>/storage-secrets.json` | `0600` | Holds remembered sign-ins, tokens and S3 keys as `{ encrypted, data }`. Remember defaults to on. Without a usable keychain the app warns and keeps them unencrypted. |
| `storage-secrets-unread.json` | `<userData>/storage-secrets-unread.json` | `0600` | Holds credentials that could not be decrypted when new ones had to be saved. A later successful read restores missing services, skipping those disconnected since (`without`). |
| `storage-secrets-unopened-<id>.json` | `<userData>/storage-secrets-unopened-<id>.json` | as it was | One of the two files above that could not even be opened when another had to take its place, renamed. `storage-secrets-unread.json` names it, and the first start that can open it restores its sign-ins and deletes it. |
| `mcp-tools.json` | `<userData>/mcp-tools.json` | default | Cached MCP tool list from the last linked window, served to `tools/list` while no window is linked, with the app's own tools that the cached list lacks. |
| IndexedDB `nuocad-unsaved` | `<userData>/IndexedDB/` (origin `app://nuocad`) | default | Copies of designs with unsaved changes kept for recovery after a crash (`src/ui/keptCopies.ts`). Deleted on Save, Discard Changes with the window, or Discard in the recovery window; can be turned off in Preferences › General. |
| `electron/build.json` | Inside packaged app (`dist/desktop-app/electron/build.json`) | default | `{ "updates": "install" \| "notify" \| "off" }` written by `scripts/electron-package.ts`. |
| `bridge-mcp-token` | `~/.config/nuocad/bridge-mcp-token` (or `$XDG_CONFIG_HOME/nuocad/`) | `0600` | Shared MCP client bearer credential used by both `nuocad-desktop` and `nuocad-bridge`. |
| `bridge-current.port` | `~/.config/nuocad/bridge-current.port` | `0600` | Active loopback port written while listening and removed on stop (read by `nuocad-mcp` auto mode). |
| `bridge.json` | `~/.config/nuocad/bridge.json` | user | Compute adapter configuration for the `This computer` provider (re-read on every job; defaults to local `vllm serve` on `http://127.0.0.1:10000/v1`). |

## Examples

### Build and run the desktop app from source

```bash
bun install --frozen-lockfile
scripts/kernel/sketch-file.sh
scripts/kernel/fetch.sh   # or scripts/kernel/dev.sh release (needs Docker) if unpublished
bun run electron
```

### Run the automated smoke test against a fresh profile

```bash
bun run build:electron
npx electron dist/electron/main.js --smoke
```

Expected output includes `smoke: apis {"showOpenFilePicker":true,...,"secureContext":true}` followed by `smoke: ready`, exiting `0`.

### Check health of a running desktop MCP listener

```bash
curl -s http://127.0.0.1:8765/v1/health
# {"ok":true,"name":"nuocad-desktop","version":"0.11.0"}
```

## Related

- [Getting Started with NuoCAD Desktop (Tutorial)](tutorial.md)
- [NuoCAD Desktop How-To Guides](howto.md)
- [Desktop Architecture & Security (Explanation)](explanation.md)
- [Compute & Local Bridge](../compute-bridge.md)
- [NuoCAD as a Library](../library.md)
- [Desktop Edition Plan](../plans/2026-12-20-electron-edition.md)
