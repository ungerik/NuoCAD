# Getting Started with NuoCAD Desktop

In this tutorial, you will build and launch NuoCAD's Electron desktop app from source, turn on its built-in MCP listener, and have a local AI agent create your first parametric sketch directly in the live window — without installing or pairing `nuocad-bridge`.

## What You'll Need

- A clone of the NuoCAD repository
- **Bun** ≥ 1.3 and **Node.js** ≥ 22 (`bun --version` and `node --version`)
- **Claude Code** (`claude`) or **OpenAI Codex CLI** (`codex`) for Step 4 (or `curl` to verify the endpoint directly)
- macOS (Apple silicon), Windows x64, or Linux x64 with a graphical display

## Step 1: Install Dependencies

From the repository root, install the pinned dependencies (including Electron):

```bash
bun install --frozen-lockfile
scripts/kernel/sketch-file.sh
scripts/kernel/fetch.sh
```

The first command downloads the exact Electron version pinned in `package.json` alongside Vite, React and Three.js. The second gets the sketch solver's WebAssembly file, or builds it with Rust where no release has it. The third gets the kernel module, NuoCAD's WebAssembly file with OpenCascade inside. Where it says that these sources have no published module, build it with `scripts/kernel/dev.sh release` (needs Docker; half an hour the first time).

## Step 2: Build and Launch NuoCAD Desktop

Build the browser app, Electron main process, and sandboxed preload, then open the desktop window:

```bash
bun run electron
```

Within a few seconds, the **NuoCAD** window opens on a dark background, loads the CAD runtime WebAssembly worker over `app://nuocad/`, and displays the 3D viewport with an empty design titled `Untitled — NuoCAD`.

> **Tip for UI development:** If you are actively editing `src/ui/`, run `bun run electron:dev` instead. It starts Vite's hot-reloading dev server and opens Electron against it (`NUOCAD_DEV_URL`).

## Step 3: Turn On Agent Access

Inside the running NuoCAD Desktop window:

1. At the top left of the window, choose **NuoCAD › Preferences…** and select **Services › Compute & MCP**. You can also open Preferences with the gear at the top right or with `Ctrl+,` (`Cmd+,` on a Mac).
2. Under **MCP & Agent access** (the page's first section), check **Let a local agent work in this window (MCP)**.

The status lines immediately confirm two things:
- NuoCAD is listening on `http://127.0.0.1:8765` (with no external bridge process needed).
- The open window is linked to the listener.

In a separate terminal, verify the listener is responding:

```bash
curl -s http://127.0.0.1:8765/v1/health
```

You should see:

```json
{"ok":true,"name":"nuocad-desktop","version":"0.11.0"}
```

> **If port `8765` is already in use** (for example, by a running `nuocad-bridge`), Preferences names the holder and shows a **Use Port `<N>`** button. Click it to bind the next free port automatically.

## Step 4: Connect Your AI Agent

Back in **Preferences › Compute & MCP › MCP & Agent access**:

1. Click **Copy Setup Commands**.
   - NuoCAD copies the ready-to-run `claude mcp add` and `codex mcp add` commands (including your local bearer token from `~/.config/nuocad/bridge-mcp-token`) to your clipboard and displays a redacted preview with `<credential>`.
2. Paste and run the command for Claude Code or Codex in your terminal.
3. Click **Open MCP Debug Window** in Preferences to watch incoming agent calls live in a second window.

## Step 5: Let the Agent Create Geometry in Your Window

Start Claude Code or Codex in your terminal and ask it to model a simple part in your open NuoCAD window — for example:

> "In NuoCAD, create a 60 × 40 mm rectangle sketch on the XY plane and extrude it 10 mm."

Watch what happens:
- The **Agent** chip in NuoCAD's app bar displays each call's `intent` (for mutations like `execute`) or tool name (for reads like `get_state` and `screenshot`) as it runs.
- The 60 × 40 × 10 mm block appears live in your 3D viewport and in the feature timeline.
- The window title marks the design as edited (`• Untitled — NuoCAD` on Windows/Linux, or the edited dot in the close button on macOS).
- Every step lands in the same append-only design log as your own edits, so **Undo** undoes the agent's operation cleanly.
- In the **NuoCAD MCP Debug** window, you can expand every call to inspect its arguments, before/after revision numbers, and any screenshots the agent took.

## Step 6: Run the Automated Smoke Check (Optional)

Choose **NuoCAD › Quit NuoCAD**. When prompted about your unsaved block, choose **Discard Changes**. Then run the built-in smoke test to confirm the app starts cleanly on a fresh profile:

```bash
npx electron dist/electron/main.js --smoke
```

You should see a JSON line of available browser APIs followed by:

```text
smoke: ready
```

## What You Built

You built and launched NuoCAD Desktop from source, verified its sandboxed `app://nuocad/` window and built-in loopback MCP listener, connected Claude Code or Codex without `nuocad-bridge`, and watched an AI agent edit the live parametric CAD document while inspecting its traffic in the MCP Debug Window.

### Next Steps

- **Configure Vectorize or local compute (`bridge.json`), package installers, or set up macOS signing:** [Desktop How-To Guides](howto.md)
- **Look up IPC channels, environment variables, fuses, and HTTP routes:** [Desktop Reference](reference.md)
- **Understand the security boundary, token pinning, and LGPL packaging choices:** [Desktop Architecture & Security (Explanation)](explanation.md)
