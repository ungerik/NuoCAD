# Privacy: the NuoCAD plugin

The NuoCAD plugin for Claude Code, Codex, Antigravity and the ChatGPT desktop app collects no personal data and
sends nothing to its author or to anyone else.

- **What runs:** a launcher (`bin/nuocad-mcp.mjs`) and NuoCAD's MCP server, `nuocad-mcp`, both on your computer.
  The server talks to the agent that started it, over that process's standard input and output, and to a NuoCAD open
  on the same computer when you let agents in there (below). It talks to nothing else.
- **What it reads and writes:**
  - **In one folder** (README.md, "Where files go"; with no project folder given, `~/NuoCAD`, never the home folder
    itself): it reads and writes `.nuocad` designs and `.jsonl` logs, writes exports (STL, 3MF, STEP, DXF), and reads
    the STEP, mesh and image files an agent names. It keeps a copy of those files in the design.
  - **In a cache folder**, on the first start: the runtime it installs (README.md, "What it runs and fetches").
  - **In NuoCAD's settings folder** (`~/.config/nuocad`), to find a NuoCAD open on this computer: it reads the settings
    of `nuocad-bridge` (`bridge.json`, which may name another folder for the next two), and the port and access token
    that `nuocad-bridge` or NuoCAD's desktop app keep there. It writes nothing there and sends the token only to that
    port on this computer, after asking it, without the token, whether NuoCAD is there. Two cases are left in which
    another program on this computer can get the token: it answers as NuoCAD does, or it takes the port after
    `nuocad-bridge` crashed while the agent was already working in your open NuoCAD. The token lets a program work in a
    NuoCAD where you let agents in, as an agent does.

  Nothing else. What the agent can do with files in an open NuoCAD is below.
- **What a design file tells others:** a STEP file the agent imports from the folder stays linked, so that a changed
  file can be read again. For that the design records the file's full path on your computer, which can contain your
  user name, and anyone you give the design file to can read it. An import with `link: false` records no path.
- **What goes over the network:** on the first start only, npm downloads the packages `package-lock.json` pins, from
  registry.npmjs.org, and NuoCAD's release from github.com. Those requests carry what any npm install carries (your
  IP address, npm's user agent); npm's and GitHub's own privacy policies apply to them. The ZIP for the ChatGPT
  desktop app carries the packages inside it and downloads nothing. While it runs, the server makes no requests
  beyond this computer: no telemetry, no analytics, no crash reports, no account.
- **When NuoCAD is open:** the server asks `nuocad-bridge` or the desktop app, on `127.0.0.1`, whether a NuoCAD tab or
  window is linked. One is linked only while "Let a local agent work in this tab (MCP)" is on in NuoCAD (Preferences ›
  Compute & MCP; in the desktop app it reads "in this window"). Then the agent's calls go to it, and the design you
  have open is what the agent reads and changes.
  Its commands save, open and import no files there. They can read a STEP file again that you inserted as a linked
  file, where NuoCAD may still read it without asking you, and they can list, open and delete the unsaved designs
  NuoCAD kept in case of a crash; NuoCAD asks you first before it replaces unsaved changes or deletes a kept copy.
  Only if you also turn on "Let the agent use the mouse and keyboard" on the same page (off by default) can it click
  and type in NuoCAD as you do, and so save the design to the file it is open from, in whatever folder that file is.
- **What the agent sees:** whatever the server answers it: the design, its measurements, and pictures of it. In an open
  NuoCAD that includes what you have selected, after version 0.12.0 also what you select and change while you work and
  what you answer when the agent asks you something there, and, when the agent asks for it, a picture of your own view.
  In the 3D view that `show_design` puts into the chat, it includes what you click there. That view gets the design's
  shape through the app you chat in, and asks for no access to the network. Where the agent sends that is governed by
  the agent's provider (Anthropic, OpenAI or Google) and your settings there, not by this plugin.

Questions: https://github.com/ungerik/NuoCAD/issues
