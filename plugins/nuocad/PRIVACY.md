# Privacy: the NuoCAD plugin

The NuoCAD plugin for Claude Code, Codex, Antigravity and the ChatGPT desktop app collects no personal data and
sends nothing to its author or to anyone else.

- **What runs:** a launcher (`bin/nuocad-mcp.mjs`) and NuoCAD's MCP server, `nuocad-mcp`, both on your computer.
  The server talks only to the agent that started it, over that process's standard input and output, and, from the
  release after `v0.1.0`, to `nuocad-bridge` on this machine (below).
- **What it reads and writes:** `.nuocad` designs and `.jsonl` logs in one folder, and image files an agent names for a
  canvas in that folder (README.md, "Where files go"; with no project folder given, `~/NuoCAD`, never the home
  folder itself), and, on the first
  start, the runtime it installs into a cache folder (README.md, "What it runs and fetches"). From the release after
  `v0.1.0` it also reads the port and access token `nuocad-bridge` keeps in its config folder (`~/.config/nuocad`),
  to find a NuoCAD tab open on this machine. Nothing else.
- **What goes over the network:** on the first start only, npm downloads the packages `package-lock.json` pins, from
  registry.npmjs.org, and NuoCAD's release from github.com. Those requests carry what any npm install carries (your
  IP address, npm's user agent); npm's and GitHub's own privacy policies apply to them. The ZIP for the ChatGPT
  desktop app carries the packages inside it and downloads nothing. While it runs, the server makes no requests
  beyond this machine: no telemetry, no analytics, no crash reports, no account. From the release after `v0.1.0` it
  asks `nuocad-bridge` on `127.0.0.1` whether a NuoCAD tab is linked, and when one is, the agent's calls go to that
  tab through the bridge, so the design you have open is what the agent changes.
- **What the agent sees:** whatever the server answers it: the design, its measurements, and pictures of it. Where
  the agent sends that is governed by the agent's provider (Anthropic, OpenAI or Google) and your settings there,
  not by this plugin.

Questions: https://github.com/ungerik/NuoCAD/issues
