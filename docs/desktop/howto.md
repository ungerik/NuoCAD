# NuoCAD Desktop How-To Guides

Task-oriented guides for connecting AI agents, configuring compute providers, building and signing packages, and troubleshooting NuoCAD's Electron desktop edition.

For exact flags, IPC APIs, and file paths, see the [Desktop Reference](reference.md). If you are new to NuoCAD Desktop, start with the [Getting Started Tutorial](tutorial.md).

---

## How to Connect a Storage Account

1. Choose **File › Save As…** or **File › Open…** and select Dropbox, OneDrive, Google Drive or GitHub.
2. Click **Connect** for that service and complete sign-in in your browser. For GitHub, click **Copy Code
   and Open GitHub**, enter the code and use **Choose Repositories…** to grant access. If Google Drive
   shows a token field, this build lacks the [Google sign-in setting](reference.md#storage-sign-in-srcelectroncloudsignints).
3. Leave **Remember** on to reconnect after restarting. If NuoCAD warns that the computer has no usable
   keychain, turn it off to avoid keeping credentials unencrypted.
4. Save the design or choose one to open. **Save** returns to the same place. To create a GitHub repository
   with desktop sign-in, create it on GitHub first and select **Existing repository** in NuoCAD.

If the keychain could not decrypt saved sign-ins, restart with the keychain available. If the saved sign-in file
could not be opened (for example because of file permissions), NuoCAD sets it aside as
`storage-secrets-unopened-<id>.json` in its [user data folder](reference.md#on-disk-state-and-configuration-files);
make that file readable for your account again and restart to restore its sign-ins. **Disconnect** forgets
one service. Turning off **Remember** clears all saved credentials, including any set aside for recovery.

---

## How to Open a Design Link

1. Choose **File › Open Link…**. Paste a NuoCAD link or the HTTPS address of a design file and press **Enter**.
2. If you have unsaved changes, cancel and save them first. For a file on another site, check the host before
   choosing **Load it**. NuoCAD skips this question for GitHub's file server.
3. Use **Save** to keep an editable copy. When viewing a design or playing a demo, press **Esc** to return to yours.

Try `nuocad://open#demo=ribs` to play a demo through the packaged app's registered link handler. If your system
doesn't recognise the scheme or cuts a long link short, paste the original link into **File › Open Link…**.
See [Design links](../design-links.md) for playback and presentation options.

---

## How to Connect Claude Code or Codex to the Desktop App

Connect a local AI coding agent directly to your open NuoCAD Desktop window without installing or running `nuocad-bridge`.

### Prerequisites

- NuoCAD Desktop running (packaged install or `bun run electron`).
- Claude Code (`claude`) or OpenAI Codex CLI (`codex`) installed.

### Steps

1. Open **Preferences › Compute & MCP** in NuoCAD Desktop.
2. Under **MCP & Agent access**, enable **Let a local agent work in this window (MCP)**.
3. Confirm the status line reports that NuoCAD is listening on `127.0.0.1:8765` (or another chosen port) and that the window is linked.
4. Click **Copy Setup Commands**.
   - The main process copies the full `claude mcp add` and `codex mcp add` commands (including your bearer credential from `~/.config/nuocad/bridge-mcp-token`) directly to your clipboard.
   - Preferences shows a redacted preview with `<credential>` so the live token never enters the renderer page.
5. Paste and run the command for your agent in a terminal.
6. *(Optional)* Enable **Let the agent move my view to show its work** or **Let the agent use the mouse and keyboard** in **Preferences › Compute & MCP › MCP & Agent access**.

### Verification

Check that the desktop listener is healthy and linked:

```bash
TOKEN=$(cat ~/.config/nuocad/bridge-mcp-token)
curl -s http://127.0.0.1:8765/mcp/status -H "Authorization: Bearer $TOKEN"
```

Expected output:

```json
{"name":"nuocad-desktop","linked":true,"sessions":0}
```

Then ask your agent to inspect the current design (for example, call `get_state`). The app bar's **Agent** chip shows the active call.

### Troubleshooting

- **Port `8765` is already held by `nuocad-bridge`:** Preferences detects the holder via `/v1/health` and displays a **Use Port `<N>`** button for the next free port in the range `8765–8774`. Click it, or stop `nuocad-bridge`.
- **Agent receives `Unavailable` ("no NuoCAD window is linked"):** Open the NuoCAD window (on macOS, click the Dock icon if all windows were closed) and ensure **Let a local agent work in this window (MCP)** is enabled.
- **`nuocad-mcp` auto mode connects to the wrong port:** The desktop app writes its active port to `~/.config/nuocad/bridge-current.port` while listening and removes it on stop. Restart `nuocad-bridge` if you stopped desktop Agent access and want `nuocad-mcp` to discover a running bridge again.

---

## How to Inspect Agent Calls in the MCP Debug Window

Watch every MCP request, reply, screenshot, and tool list an agent sees in real time, or export a session as a regression test.

### Prerequisites

- Agent access enabled and listening in **Preferences › Compute & MCP › MCP & Agent access**.

### Steps

1. Open **Preferences › Compute & MCP › MCP & Agent access**.
2. Click **Open MCP Debug Window**.
   - NuoCAD opens a dedicated `NuoCAD MCP Debug` window served from `http://127.0.0.1:<port>/debug` using a one-time access code in the URL fragment.
3. Inspect live calls under **Calls**, inspect each agent's latest screenshot or trigger a **Look** snapshot under **Agent canvases**, or check **What an agent sees now**.
4. Export a session as a JSON transcript (for bug reports) or as a calls file for `tests/sessions/`.

### Verification

Trigger any MCP call from Claude Code or Codex; it appears at the top of **Calls** with its arguments, before/after revisions, timing, and rendered images.

### Troubleshooting

- **"Agent access is not listening: turn it on first."** Enable **Let a local agent work in this window (MCP)** and ensure the port is not in a `taken` or `failed` state.
- **Debug window stops updating after a port change:** Changing ports or disabling Agent access closes the old debug window because its debug token is bound to that listener instance. Click **Open MCP Debug Window** again.

---

## How to Configure Compute Providers and Local Programs (`This computer`)

Run Vectorize (`svg.vectorize`) on a Hugging Face Endpoint, Hugging Face Space, or local programs configured in `bridge.json` without starting `nuocad-bridge`.

### Prerequisites

- For cloud providers: a Hugging Face token (`hf_...`) and either an Inference Endpoint URL or a Space ID (`owner/name`).
- For **This computer**: either a local `vllm serve` listening on `http://127.0.0.1:10000/v1` (the built-in default) or a configured `~/.config/nuocad/bridge.json` (see [Compute & Local Bridge](../compute-bridge.md#config)).

### Steps

1. Open **Preferences › Compute & MCP › Compute provider**.
2. Select a provider under **Run Unlimited-SVG on**:
   - **HF Endpoint:** Enter **Endpoint URL** (HTTPS) and **Model name**. Paste your Hugging Face token and click **Keep**.
   - **HF Space:** Enter **Space** (or leave blank for the default demo Space). Optionally paste your Hugging Face token and click **Keep**.
   - **This computer:** NuoCAD reads `~/.config/nuocad/bridge.json` on every job (no restart required after editing `bridge.json`).
3. Click **Test Connection**.

### Verification

- **Test Connection** displays a green status line naming the reachable endpoint, Space, or local adapters (for example, `This computer runs: unlimited-svg (svg.vectorize): ready, the server of adapter unlimited-svg (http://127.0.0.1:10000/v1) answers and serves Unlimited-SVG..`).
- Beside **Hugging Face token**, Preferences displays either `Kept in the system keychain` or `Kept in a file only your account can read`.

### Troubleshooting

- **"The Hugging Face token was kept for `<origin>`, not `<new-origin>`":** For security, a token stored for a custom endpoint or non-default Space is pinned to that origin. Click **Forget Token**, enter the new endpoint or Space address, paste the token again, and click **Keep**.
- **"The Hugging Face token goes over https only":** Plain `http://` endpoints are permitted only on loopback (`localhost`, `127.0.0.1`, `[::1]`). Use `https://` for remote hosts.
- **"The compute provider changed in Preferences › Compute since this started":** Changing the provider while a canvas image is being prepared aborts the job so data is never sent to an unintended provider. Re-run Vectorize.
- **Linux shows "Kept in a file only your account can read":** No desktop secret service (`gnome_libsecret` or `kwallet`) is active; NuoCAD deliberately avoids Chromium's `basic_text` fallback and stores the token in `<userData>/compute-token.json` with mode `0600`.

---

## How to Package the Desktop App Locally (and Set Up macOS Local Signing)

Build installable desktop packages or an unpacked app bundle in `dist/desktop/`, and avoid repeated macOS keychain password prompts across local builds.

### Prerequisites

- Node.js ≥ 22, Bun ≥ 1.3, Bash ≥ 3.2, `bun install --frozen-lockfile`, and both WebAssembly files in place (`scripts/kernel/sketch-file.sh` and `scripts/kernel/fetch.sh`, or `scripts/kernel/dev.sh release` with Docker where no module is published for the checkout's sources).
- On macOS, `openssl` (`brew install openssl`) if creating the local signing identity.

### Steps

1. *(macOS, once per Mac)* Create the local self-signed signing identity so every local build keeps the same keychain identity:

   ```bash
   scripts/macos-local-signing.sh
   ```

   Enter your macOS login password when prompted to mark `NuoCAD Local Signing` trusted for code signing.
2. Package for your current OS into `dist/desktop/`:

   ```bash
   bun run package:desktop
   ```

   Or build an unpacked directory only for faster inspection:

   ```bash
   bun run package:desktop --dir
   ```

   Target a specific platform with `--mac`, `--win`, or `--linux`.
3. On macOS, the first time `codesign` uses `NuoCAD Local Signing`, choose **Always Allow**.

### Verification

- Check the local signing identity status on macOS:

  ```bash
  scripts/macos-local-signing.sh --check
  ```

- Confirm the expected build output in `dist/desktop/`:
  - macOS: `NuoCAD-mac-arm64.dmg`, `NuoCAD-mac-arm64.zip`, `latest-mac.yml`
  - Windows: `NuoCAD-win-x64.exe`, `NuoCAD-win-x64.exe.blockmap`, `latest.yml`
  - Linux: `NuoCAD-linux-x64.AppImage`, `latest-linux.yml`

### Troubleshooting

- **`electron-package` fails with `package.json`, missing WebAssembly, or LGPL check errors:** Run `scripts/kernel/sketch-file.sh` for the sketch solver, and `scripts/kernel/fetch.sh` (or `scripts/kernel/dev.sh release` with Docker where no module is published) for the kernel module of the checkout.
- **Removing the macOS local signing identity:** Run `scripts/macos-local-signing.sh --remove` to revert local macOS builds to ad hoc signing.
- **Why local builds show developer wording and disable auto-updates:** Only `--release` sets `VITE_DESKTOP_RELEASE=github` and writes `"updates": "install"` (or `"notify"`) into `electron/build.json`.

---

## How to Cut a Signed Desktop Release on GitHub

Publish macOS (signed & notarized), Windows, and Linux desktop installers on the release that holds the version's `nuocad` npm tarball, via `.github/workflows/desktop.yml`.

### Prerequisites

- Repository secrets configured for macOS signing and notarization (without them, macOS builds ad hoc with a workflow warning and `"notify"` update mode):
  - `MAC_CSC_LINK` — Base64-encoded Developer ID Application `.p12` certificate
  - `MAC_CSC_KEY_PASSWORD` — Password for the `.p12` certificate
  - `APPLE_API_KEY_P8` — Contents of the App Store Connect API `.p8` key
  - `APPLE_API_KEY_ID` — App Store Connect API Key ID
  - `APPLE_API_ISSUER` — App Store Connect Issuer UUID
- One more secret for the Google Drive sign-in, on every system (without it the app asks for an access token there, and the workflow warns):
  - `NUOCAD_GOOGLE_DESKTOP_SECRET` — The client secret of the "Desktop app" client in NuoCAD's Google Cloud project
- The kernel module for the commit's sources published as a `kernel-<name>` GitHub release with its source archive ([kernel-api.md](../kernel-api.md#publishing-a-module)); `desktop.yml` fetches only a published module.

### Steps

1. Merge a pull request with its version bumped ([release.md](../release.md)). There is no tag to push: publishing makes it.

2. Monitor the `deploy` workflow on GitHub Actions until it has published the version with its package. It then starts the `desktop` workflow on the version's tag, a run of its own, which runs:
   - `solver` and `kernel` (gets the sketch solver and fetches the published kernel module, checking that its source archive is present)
   - `desktop` matrix (`macos-15`, `windows-latest`, `ubuntu-latest` running `bun run package:desktop --<system> --release`)
   - `publish` (uploads the desktop files to the version's release, then marks it **Latest** if it is the highest `vX.Y.Z` that has them all).

   When GitHub has no macOS runner it gives that job up after 15 minutes. `desktop.yml`'s last job then starts `desktop-retry`, which re-runs jobs that got no runner, up to ten attempts.

### Verification

Confirm the published GitHub Release contains `nuocad-<version>.tgz`, all three installers, `NuoCAD-mac-arm64.zip`, `.blockmap` files, and `latest*.yml` manifests, and test the direct download link:

```bash
curl -sI https://github.com/ungerik/NuoCAD/releases/latest/download/NuoCAD-mac-arm64.dmg | head -n 5
```

### Troubleshooting

- **`publish` of a version fails with "the source archives' release `lgpl-sources-...` is not published":** `deploy.yml` publishes them before it publishes the version, so this happens only for a tag pushed by hand. Let the `deploy` run for the commit on `main` finish, then re-run the `publish` job.
- **A version has no desktop files:** Look at the `desktop` run of its tag. Re-run its failed jobs, or (for versions after `v0.24.0`, as GitHub takes the workflow from that tag) start it again with `gh workflow run desktop.yml --ref vX.Y.Z -f publish=true`. A release that lacks some of the files gets the whole set of the new build (old `latest*.yml` files are removed first and uploaded last, because desktop installers are not byte-reproducible and `latest*.yml` pins exact hashes); a release that has them all keeps them.
- **Testing the build without publishing:** Trigger the `release` workflow manually via **Actions › release › Run workflow** (`workflow_dispatch`); it checks everything, builds unsigned artifacts and skips `publish`. **Actions › desktop › Run workflow** on a branch builds the desktop app alone. It still requires a published kernel module for the branch's sources.

---

## How to Manage Automatic Updates

Control when NuoCAD Desktop checks GitHub Releases for new versions and installs them.

### Prerequisites

- An installed GitHub Release build (`updates` mode `"install"` or `"notify"` in `electron/build.json`). Local/unpackaged builds have updates set to `"off"`.

### Steps

1. **Toggle automatic checks:** Open **Preferences › General** and toggle **Check for updates automatically**.
   - When enabled, NuoCAD checks GitHub Releases 10 seconds after startup and once every 24 hours.
2. **Check manually:** Choose **Help › Check for Updates**.
3. **Install a ready update:** Quit NuoCAD normally (it installs on exit), or choose **Help › Restart to Update (`<version>`)**.
   - If you have unsaved changes, NuoCAD prompts **Discard Changes / Cancel** before starting the installer. Clicking **Cancel** keeps your window open; the update still installs on your next quit.
4. **On an ad hoc-signed macOS build (`notify` mode):** Choose **Help › Download NuoCAD `<version>`** to open the GitHub Release page in your browser.

### Verification

Choose **Help › Check for Updates**; the status bar reports `NuoCAD is up to date`, download progress, or the ready version.

### Troubleshooting

- **Help › Check for Updates is not shown (or `updates.check()` resolves to an `UpdateState` with `message: "this build does not update itself (it is not an installed release)"`):** You are running `bun run electron` or a local `package:desktop` build without `--release`, where update mode is `"off"` and the Help and NuoCAD menus hide the update item.
- **Update fails to install after closing the window:** NuoCAD displays an error dialog (`NuoCAD could not update`) and reopens the main window so you can retry with **Help › Check for Updates**.
- **Linux AppImage sandbox notice:** On distributions that restrict unprivileged user namespaces (such as Ubuntu 24.04 with default AppArmor), the AppImage may run with Chromium's sandbox disabled (`--no-sandbox`). See the [Explanation](explanation.md#trade-offs) for details.

## Related

- [Getting Started Tutorial](tutorial.md)
- [Desktop Reference](reference.md)
- [Desktop Architecture & Security (Explanation)](explanation.md)
- [Compute & Local Bridge](../compute-bridge.md)
