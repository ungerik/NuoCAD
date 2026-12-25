# Privacy: the NuoCAD plugin

The NuoCAD plugin for Claude Code, Codex, Antigravity and the ChatGPT desktop app collects no personal data and
sends nothing to its author or to anyone else.

- **What runs:** a launcher (`bin/nuocad-mcp.mjs`) and NuoCAD's MCP server, `nuocad-mcp`, both on your computer.
  The server talks only to the agent that started it, over that process's standard input and output, and — in NuoCAD
  `v0.2.0` and newer (once the plugin's lockfile is updated past `v0.1.0`, or when pointed at a checkout via
  `NUOCAD_MCP`) — to `nuocad-bridge` or NuoCAD Desktop's built-in listener (`nuocad-desktop`) on this machine (below).
- **What it reads and writes:** `.nuocad` designs and `.jsonl` logs in one folder, and image files an agent names for a
  canvas in that folder (and in standalone headless NuoCAD `v0.2.0` and newer, STEP, mesh and `inspect.compare_picture`
  reference image files read from that folder and STL, 3MF, DXF and STEP exports written there; see README.md, "Where
  files go"; with no project folder given, `~/NuoCAD`, never the home folder itself), and, on the first
  start, the runtime it installs into a cache folder (README.md, "What it runs and fetches"). In NuoCAD `v0.2.0` and
  newer it also reads the port and access token `nuocad-bridge` / `nuocad-desktop` keep in their config folder
  (`~/.config/nuocad`), to find an open NuoCAD tab or desktop window on this machine. Nothing else.
- **What goes over the network:** on the first start only, npm downloads the packages `package-lock.json` pins, from
  registry.npmjs.org, and NuoCAD's release from github.com. Those requests carry what any npm install carries (your
  IP address, npm's user agent); npm's and GitHub's own privacy policies apply to them. The ZIP for the ChatGPT
  desktop app carries the packages inside it and downloads nothing. While it runs, the server makes no requests
  beyond this machine: no telemetry, no analytics, no crash reports, no account. In NuoCAD `v0.2.0` and newer it
  asks `nuocad-bridge` or `nuocad-desktop` on `127.0.0.1` whether a NuoCAD tab or window is linked, and when one is —
  provided no design change or `file` call has already run on the headless design — the agent's calls go to that
  open app, so the design you have open is what the agent changes.
- **What the agent sees:** whatever the server answers it: the design, its measurements, and pictures of it. Where
  the agent sends that is governed by the agent's provider (Anthropic, OpenAI or Google) and your settings there,
  not by this plugin.

Questions: https://github.com/ungerik/NuoCAD/issues
