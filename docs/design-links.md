# Design links

Try [the ribs demo](https://nuocad.com/#demo=ribs) or [show the finished part](https://nuocad.com/#demo=ribs&mode=view&ui=none).
In the browser or desktop app, choose **File › Open Link…**, paste a link or the HTTPS address of a design file
and press **Enter**. The packaged desktop app also registers links such as `nuocad://open#demo=ribs`.

## Share a design

Choose **File › Copy Link…** to share the design as it is now. The link includes every step, even one you undid,
with its time and description. Tick **Include my session** only if you also want to share your view, clicks,
voice notes and export history. For a built-in demo, use **Copy Link** on its card in **Help › Demos…**.

Anyone with the link can open the design. Your browser can keep the address in its history but sends only the part before `#` to nuocad.com.

## What opens

An editable design opens as an unsaved copy. **Save** asks where to keep it. Viewing and playing leave your
design in place. Press **Esc** to return to it. If you have unsaved changes, NuoCAD asks before opening the
link and the browser offers a new tab. Save first if you might need to stop a slow build. **Stop** in the
**Still building…** message reloads the page.

Opening another design, demo or recording while a link loads cancels the link. **Back** also cancels a loading
link in the address bar, though an editable copy can still open if replacement has already begun. The browser
removes the link from the address when you first edit the copy, replace it or leave the view or playback.

## Write a link

Start with `https://nuocad.com/#` and give one source. Join options with `&`, as in
[`#demo=ribs&step=2&loop`](https://nuocad.com/#demo=ribs&step=2&loop). Encode spaces as `%20` and an
ampersand inside a value as `%26`.

- `demo=ribs` names a [built-in demo](../demos/README.md) by its file name without the extension.
- `file=…` holds the design file as base64url text. Copy Link puts it last.
- `url=https://example.com/bracket.nuocad` loads the file at that address each time.

| Option | What it does |
|---|---|
| `mode` | `play` shows construction step by step (default for demos). `edit` opens a copy (default for files). `view` shows the design read-only. |
| `at` | Start playback here or view or edit the design up to this step. Use a whole number from 0 (empty) to 9,999,999. Playback starts at the beginning by default. View and edit default to the end. |
| `pace` | `even` spaces steps evenly (default). `recorded` follows the original timing with long pauses shortened. `fast` skips the pauses. |
| `step` | Wait 0.1 to 60 seconds between even steps (default 1.5). |
| `speed` | Multiply recorded speed by 0.1 to 100 (default 1). Giving `speed` without `pace` or `step` selects recorded timing. |
| `loop`, `paused` | `loop` repeats from the start. `paused` waits for a click before playing. Both are off by default. Voice notes may need a click to start. |
| `ui=none` | Present just the 3D view in `mode=view` or `mode=play`. Click **NuoCAD** to restore the full interface, the default. |
| `cam` | Choose `iso`, `front`, `back`, `left`, `right`, `top` or `bottom` in any mode. By default, viewing and playback use recorded camera moves when available. Without them, `mode=view` starts in an isometric view. |
| `name` | Give the design a name of up to 200 characters. Otherwise NuoCAD uses the demo title, file name or “Linked design”. |

## Size limits and hosting

NuoCAD warns above 2,000 characters because chat apps may cut the link. It makes links up to 32,000 characters
and reads up to 2 MiB of `file=` text (64 MiB unpacked). For larger designs, use **File › Save a Copy Without
Sessions…** and send the file or host it. Check the copy before sharing. It can still contain voice notes and export history.

Use an HTTPS address of up to 4,096 characters on port 443, without a username or password. A public GitHub
file page works too. NuoCAD asks once per host per visit, except for GitHub's file server. The host sees your
IP address. NuoCAD sends no cookies or referrer and allows 30 seconds for up to 64 MiB (256 MiB unpacked).

For browsers, serve the file directly and allow cross-origin reads from `https://nuocad.com`. The browser app
refuses all redirects. The desktop app follows up to five on the same host. [Headless nuocad-mcp](library.md) checks
each destination and follows up to five, including to other hosts. Both require public internet addresses.
