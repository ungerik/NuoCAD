---
name: solidcraft-capture
description: Upstream solidcraft's real desktop app as a reference, captured or demoed live. Use when a feature ported or to be ported needs to be seen as upstream has it (a dialog, a toolbar, a construction, a result on screen), when comparing NuoCAD's UI or behaviour with upstream's, or when asked to screenshot, record, replay or demo solidcraft. Builds the app at the ledger pin and drives it from a committed shot file.
---

# solidcraft capture

`scripts/solidcraft-capture.py` builds upstream's desktop app at a revision (default: the ledger pin, so the
picture shows what NuoCAD ported), starts a fresh copy with its own settings folder, and drives it over
upstream's control channel. `--help` lists the subcommands and flags. Upstream's own reference for every
method used here is `~/Projects/solidcraft/docs/control-protocol.md` (the **UI** section),
`~/Projects/solidcraft/docs/mcp.md`, and the extracted command ids in NuoCAD's `docs/generated/`.

## Steps

1. **Build.** `scripts/solidcraft-capture.py build` (minutes the first time a revision is built; the binary is
   kept in `~/.cache/nuocad/solidcraft-app/<rev12>/`). Run it in the background. A build that fails offline
   names the `cargo fetch` to run; a new build script or git-sourced crate in upstream's `Cargo.lock` is a
   question for the user first (the solidcraft-sync rule). Done when it prints the binary's path.
2. **Explore** (a new shot). `open --start sample` prints a session folder; `ctl <session> ui.handles` lists
   every clickable thing on screen by name (`toolbar:<command id>`, `tab:<NAME>`, `row:<label>`, dialog
   buttons), `ctl <session> ui.inspect` the open dialog, tool and camera, and `ctl <session> ui.screenshot
   '{"path": "/abs/x.png"}'` shows you the window. `close <session>` quits that app. Done when you know
   every handle and command id the shot needs.
3. **Write the shot** in `scripts/solidcraft-shots/<feature>.json`, named after the NuoCAD feature it
   illustrates. Prefer engine commands (`execute`, `batch`) to build the scene and the UI actions (`start`,
   `click`, `text`, `key`) only for what the picture is about: commands survive upstream's layout changes,
   clicks don't. Done when every still and clip has a `note` saying what it shows.
4. **Run.** `scripts/solidcraft-capture.py shot scripts/solidcraft-shots/<feature>.json`. The app's window
   must stay visible and uncovered until it exits: macOS draws no frame for a hidden window, and a still of
   one fails. A failing step writes `failed-step-<n>.png` beside `capture.json` and exits 1 (3 when the app
   is gone or a tool such as ffmpeg is missing; `capture.json` names the step either way). `--out` replaces
   only an earlier capture: a folder holding other files, or a live demo still open, is refused with exit 2.
   Done when it exits 0. For a **live demo** (the user watches the feature being used, then tries it), add `--live
   [PAUSE]`: upstream's agent cursor glides to each toolbar button and pick before its command runs, each step
   is followed by PAUSE seconds (default 1.5), and the app stays open for the user when the shot ends. Tell
   the user before it starts that a window will open, and leave it running for them.
5. **Look.** Open every still and a frame of every clip with Read before you show it: a still of a dialog
   still computing, a tooltip in the way or a cropped-off result is a wrong reference. Fix the shot (a
   `settle` or `wait`, a `camera`) and run again. Done when each picture shows what its `note` says.
6. **Show.** Embed the files by absolute path in the reply, with the revision and version from
   `capture.json`. Commit the shot file with the work it illustrates; the pictures stay in the cache.

## Shot file

Two worked examples: `scripts/solidcraft-shots/fillet-dialog.json` (a block made by command, Fillet clicked on
the toolbar, an edge picked by its model point while a clip records, a still of the dialog, the radius typed,
a render of the result) and `sample-plate-construction.json` (the built-in sample's timeline replayed from
empty to finished while the camera turns: a construction video).

`start` is `empty`, `sample` (the built-in sample part) or a design path relative to the shot file. `size` is
the window in points (a Retina still is twice that in pixels). Every step has one action; `note` is free text
printed as it runs.

| Action | Value and options | Does |
|---|---|---|
| `execute` | command id; `params` | `engine.execute`, then waits for the window to settle. With `"cursor": true` at the top of the shot (or `--live`), the agent cursor shows it as a person would do it |
| `batch` | `[{command, params}]`; `rollback` | `engine.batch`; any failed step fails the shot |
| `start` | command id; `params` | `ui.start`: opens the command's dialog or tool as its toolbar button does |
| `click` | a target; `button`, `double`, `shift`, `ctrl` | `ui.click`. A target is a handle name (waited for up to 5 s), `[x, y]` in points, or a `ui.at` object: `{"world": [x, y, z]}` (a model point in mm, the way to pick an edge or face), `{"sketch": [x, y]}`, `{"dimension": "d1"}` |
| `drag` | `[from, to]`, each a target; `steps` | `ui.drag` |
| `text` | string | `ui.text` (typed into the focused box) |
| `key` | egui key name (`Enter`, `Escape`, `Tab`); `cmd`, `ctrl`, `shift`, `alt` | `ui.key`, pressed and released over two frames |
| `camera` | `ui.camera` params (`yaw`, `pitch` in radians, `distance`, `target`, `fit`) | moves the view |
| `wait` / `settle` | seconds / `true` or a limit | sleep / wait until camera, tool, dialog and preview stop changing |
| `still` | file name; `crop: [x, y, w, h]` in points (needs ffmpeg) | `ui.screenshot`: the whole window |
| `render` | file name; `width`, `height`, `grid`, `axes`, `labels: "bodies"` | `ui.render`: the model alone, no window chrome, with the window's camera. A `fit` frames for the window's panels and leaves the part off-centre in a render: set `camera` `target` to the part's centre first |
| `record` | `"start"` (`file`, `fps`, default 10) / `"stop"` (`gif_width`, `hold`) | a real-time MP4 (and GIF) of the window, from `ui.screenshot` frames: about 5 a second on macOS, so a clip shows steps, not smooth motion |
| `replay` | `true` or `{seconds, steps, orbit, hold}` | plays the open design's timeline from empty to finished (`timeline.roll_to`) in `steps` even steps (default: one per feature) over `seconds` (default 15), turning the camera at `orbit` radians a second |
| `orbit` | `true` or `{angle, seconds}` | turns the camera `angle` radians (default a full turn) about its target over `seconds` (default 8) |
| `control` | any control method; `params` | the escape hatch for the rest of the protocol (`ui.prefs`, `ui.set`, `view.apply`…) |

## Rules

- Captures show upstream's brand-licensed icons (`LICENSE-BRAND`): show them in chats, plans and PR review
  comments, and keep them out of commits (porting guide §2.6). The shot file is NuoCAD's own and is committed.
- Capture at the ledger pin unless the user names another revision; a capture of upstream's head shows
  features NuoCAD has not ported. `--rev <sha>` takes any commit in `~/Projects/solidcraft`.
- The script stops only the app it started (by PID). A session you left with `open` or `--keep-open` is
  closed with `close <session>` before the turn ends; a `--live` demo stays open for the user, who quits it
  in its window.
