# Plan: design links (open a design, a demo or a presentation from NuoCAD's address)

Written 2026-12-27 from the code at `2798bbd6`. **Status: decided by the owner and L1 to L5 built,
2026-12-27** (demos, designs in the link, other addresses, viewing and presenting, the desktop app; what they leave is
under "What was built"). L6 (GitHub) and L7 (Dropbox) wait for pull request #89, L8 (accounts) for sign-in. A link's
shape is a promise: once links are out, it can grow but not change.

See [Design links](../design-links.md) for examples, options and limits in the app today.

A plan of its own rather than a part of [the construction replay](2026-11-18-construction-replay.md): playback is one of
its options, but it also covers sources, safety, storage and accounts, which that plan does not. It builds on that
plan's project file, demos, replay and Take over; on [the electron edition](2026-12-20-electron-edition.md) and
[agent views](2026-12-18-agent-views.md); and on the storage plan of pull request #89
(`2026-12-21-file-storage.md`, not on `main` yet).

## What was asked (owner, 2026-12-27)

1. Load complete file content encoded in the URL.
2. Load a file from another URL that is encoded in the NuoCAD URL.
3. Once the storage work is implemented: load from the GitHub save variations, possibly shorter than a full URL.
4. Check whether the other storage options make sense as URL arguments.
5. Once accounts are implemented: `/<username>/<design>`, as GitHub does.
6. Viewer and presentation mode options.
7. All built-in demos available by URLs that start their playback, and similar playback options for all other sources.

## The proposal in one table

Everything stands after the `#`, as `key=value` pairs joined by `&`: one source, and any options.

| Link | What it does |
|---|---|
| `https://nuocad.com/#demo=ribs` | plays the built-in demo "ribs" |
| `https://nuocad.com/#name=Bracket&file=UEsDBBQ…` | opens the design carried in the link itself |
| `https://nuocad.com/#url=https://example.com/bracket.nuocad` | fetches a design file and opens it |
| `https://nuocad.com/#gh=ungerik/NuoCAD:demos/ribs.nuocad` | opens it from a GitHub repository (after the storage work) |
| `https://nuocad.com/u/erik/bracket` | opens a design of an account (after accounts; `/u/` or a domain of its own, decision 8) |
| any of them with `mode=play` | plays its construction |
| any of them with `mode=view` | shows the finished design read-only. Add `ui=none` to hide the interface. |

## What was built (2026-12-27)

- Reading and making links: `src/project/link.ts`. Opening them in the page: `src/ui/openLink.ts`, `linkWindow.ts`,
  `fetchDesign.ts`, `copyLink.ts` and the windows `dialogs/LinkWindow.tsx`, `dialogs/CopyLinkWindow.tsx`. The guarded
  fetcher: `src/mcp/fetchDesign.ts`. The agents' commands: `src/ops/commands/link.ts`, run by `src/mcp/files.ts` and
  `src/ui/agent/designLinks.ts`. The names of the demos and the links that must stay readable: `tests/links/`.
- `gh=` and `dropbox=` are recognised and answered with "cannot open yet", not taken for an unknown option.
- `nuocad-mcp --no-fetch` disables the server's own downloads. Add `--headless` to prevent auto mode from
  sending the request to an open tab that can load the file itself.
- No recorded session holds `doc.link` or `doc.open_link`: the host runs them, as `doc.open`, and the log has no entry.
- **Left out so far**, in `TODOS.md` "Design links": the "Open in NuoCAD" button in the chat's live 3D view, the plugin's
  skill ending with a link, an "Open in the desktop app" offer on the web page, the length limits of Safari and Firefox.

## What was measured and checked (2026-12-27)

- **Links with the file inside are 3,000 to 11,100 characters** for the 23 demos measured (2,241 to 8,340 bytes; base64url adds a
  third; median 4,644 characters). Of the 184 recorded test sessions the largest file is 18,967 bytes, about 25,300
  characters. Those are designs without large imported files.
- **nuocad.com answers 404 to an unknown path** (`/nosuch`, `/foo/bar`). Path addresses need a page per path in the
  build, or a rule in the web server's configuration, which lives in `ungerik/website`.
- **nuocad.com refuses to be shown inside another site**: it sends `frame-ancestors 'self'`.
- **Cross-origin reads:** `raw.githubusercontent.com` and `cdn.jsdelivr.net` allow them. `github.com/…/raw/…` does not
  (it redirects with an empty allow header).
- **Nothing stops a design that hangs the kernel.** The runtime is one worker and `RuntimeClient` (`src/runtime/client.ts`)
  has no time limit; the page stays up but every later command waits. Only a reload helps.
- **The desktop app's page may not fetch from other sites** (`connect-src 'self'`, `src/electron/appFiles.ts`).
- **Saved designs have already changed what they build.** `docs/cad-api.md` §9 lists breaks after which a saved design
  builds differently, two of them on 2026-12-18. That is tolerable for a file its owner opens and repairs; it breaks a
  link someone else follows. See decision 3 (the promise about old links).

How long a link may be, by where it is sent. Chrome was measured (the built app, headless, 2026-12-27: the page got all
of 32, 64, 512 and 1,900 KiB); the other figures come from secondary sources, some of which disagree:

| Where | About how long | Effect |
|---|---|---|
| Browsers' own limit | Safari 80,000; Firefox stops showing it after 65,536; Chrome at least 1,900 KiB (measured) | designs without imports should fit |
| Discord message | 2,000 (4,000 with Nitro) | no demo fits as a file link without Nitro |
| Telegram, Zoom chat | 4,096 | 6 of the 23 demos fit, barely |
| Slack | 4,000 recommended, cut at 40,000 | fits |
| Older Windows programs | about 2,000 | file links do not fit |

Copy Link shows the length and warns above 2,000 characters that some chat apps cut the link. Above 32,000
it disables copying and suggests sending or hosting the file. Imported files can put a design over that limit.

## Decisions

*(Decided 2026-12-27)* The owner took every recommendation below, except the address of an account's designs
(decision 8, names kept back), of which the exact form is still open.

**1. Where in the address do the design and its options go?**
- *After the `#` (recommended).* Browsers never send that part to a server, so nuocad.com does not learn which design was
  opened, no server change is needed, and it works the same on any host and in the desktop app.
- *After a `?`.* Looks more usual, but is sent to the server, which limits its length and could log it.
- *In the path (`/demo/ribs`).* The prettiest, but needs server rules; kept for accounts (decision 8, reserved names).

**2. What does the design inside a link consist of?**
- *The `.nuocad` file itself, as text (recommended, and the direction in the request).* One format, one reader, one set of
  checks. The `file=` value is the file as base64url.
- *Only the design's steps, compressed.* Shorter, but a second format to support for good.

In the recommended form Copy Link leaves out the record of the author's camera moves, clicks and pauses, their voice
notes and their export history, unless they tick "Include my session". The steps always go along,
with their times, their descriptions and anything undone; the dialog says so.

**3. What do we promise about old links?** Today a new version may build a saved design differently, and that is
sometimes intended.
- *Promise that a link opens, and say when the result differs (recommended).* Every link shape ever released stays
  readable. When the current result is available, the file's `manifest.json` records it under `link` with the NuoCAD
  version, body count, closed bodies' total volume, bounds and a checksum of the log. Only the matching log counts.
  An edit or a cut to an earlier step invalidates that result. The app warns if the same steps build differently
  and waits until the final step to compare a replay. A set of old links is kept as a test, so
  such a change is noticed before release and decided on purpose.
- *Promise the identical result, by keeping every release online at its own address* (`nuocad.com/v/0.12.0/`) and naming
  it in the link. Exact, but old releases stay online with their old bugs and security holes, and the site grows with
  every release (14 version tags in the first week). The word `v` is reserved so this can still be added.
- *Promise that no future version changes what a saved design builds.* The strongest, but it ends the freedom to follow
  solidcraft where it changes behaviour.

**4. What happens when someone opens a link without a `mode`?**
- *Demos play; every other design opens as an editable, unsaved copy (recommended).* It is what each is for.
- *Everything opens read-only first, with an Edit button.* Calmer for viewers, one more click for everyone else.

The app asks about unsaved changes before opening a link. In a browser it also offers a new tab.

**5. Which options may a link carry?** Recommended, the same for every source:

| Option | Meaning |
|---|---|
| `mode=edit`, `view` or `play` | an editable copy; the finished design read-only; its construction played |
| `pace=even`, `recorded` or `fast` | how playback is timed: even steps (the default), as it was made, or without pauses |
| `step=1.5` | seconds between even steps, 0.1 to 60 (default 1.5) |
| `speed=2` | multiplier for recorded playback, 0.1 to 100 (default 1). Without `pace` or `step`, this selects recorded timing. |
| `at=12` | start at step 12, or view or edit the design up to that step (0 to 9,999,999) |
| `loop` | play again from the start, for a screen at a stand |
| `paused` | wait for a click before playing |
| `ui=none` | present the 3D view in `mode=view` or `mode=play`. A small NuoCAD button brings the app back. |
| `cam=iso` (or `front`, `top` …) | the starting view, including for an editable copy |
| `name=Bracket` | the design's name |

Not in the first version: changing a design's parameters from the link (`p.width=40`). It is useful for a configurable
part, but it alters the design before anyone saw it and needs its own rules; the prefix `p.` is reserved for it. An
option the app does not know is ignored with a notice, so newer links still open in older versions. Playback with voice
notes waits for a click if the browser reports no interaction with the page yet.

**6. When a link names a file on another site, do we ask before fetching it?** Fetching tells that site the visitor's IP
address and that they use NuoCAD.
- *Ask, naming the site, except for GitHub's file server (recommended).* "Load a design from example.com?" once per site
  and visit.
- *Never ask.* Smoother for presentations, but any link can make a visitor contact any site.
- *Always ask,* GitHub included.

**7. How do links reach the desktop app?**
- *File › Open Link…, plus a `nuocad://` address the app registers (recommended).* Paste the link and press Enter. The
  registered address lets a web page offer "Open in the desktop app"; long links stay on paste, because Windows may cut
  long addresses.
- *Only File › Open Link….* Less to build and nothing registered with the system.

**8. Which address do accounts get?** *(Owner, 2026-12-27)* `/u/<username>/<design>` on nuocad.com, or another domain
such as `hub.nuocad.com` or another top-level domain: **to be decided before accounts are built**. Either way user names
never share a level with the site's own pages. Options stay after the `#` (`/u/erik/bracket#mode=play`), and demos keep
`#demo=`. Until it is decided no other page takes `/u/`.

The proposal before that was `/<username>/<design>`, with the names below kept back. They still make sense as names no
user gets, so that nobody poses as the site: a user name has 3 to 39 lower-case letters,
digits or single hyphens inside, and is none of these: `about`, `account`, `admin`, `api`, `app`, `assets`, `blog`,
`demo`, `demos`, `docs`, `download`, `embed`, `explore`, `file`, `github`, `help`, `legal-notice`, `licences`, `login`,
`logout`, `new`, `nuocad`, `open`, `pricing`, `privacy`, `search`, `settings`, `signup`, `static`, `status`, `support`,
`team`, `terms`, `user`, `users`, `view`, `www`. One- and two-letter paths (`u`, `v`, `gh`) are
for our own use.

**9. May other sites show a NuoCAD design inside their own page (as a video is embedded)?**
- *Not now (recommended).* The site's setting forbids it today. Allowing it for the whole app lets a hostile page
  disguise NuoCAD's buttons. A separate, view-only address (`/embed/`, reserved) can be allowed later.
- *Yes, view-only at `/embed/`, in this plan.* Adds a page to the build and a change in `ungerik/website`.

## Sources

### In the link (point 1)

Copy Link warns above 2,000 characters and makes links up to 32,000 characters. It puts `file=` last,
so a link that was cut short loses the end of the file and nothing else. A zip's directory
stands at its end, so the cut is found, and the message says "This link is incomplete: it was probably cut by the app it
was sent with" instead of a file error.

### Another address (point 2)

- `https:` only, no user name or password in it, no other port than 443, at most 64 MiB and 30 seconds.
- The browser sends no cookies or referrer and refuses every redirect. It cannot distinguish a redirect from
  a site that is down or refuses cross-origin reads. The message suggests downloading the file and using File › Open….
- A pasted `github.com/<owner>/<repo>/blob/…` or `/raw/…` address is rewritten to `raw.githubusercontent.com`, as GitHub
  forbids reading the first two.
- In the desktop app's main process and in `nuocad-mcp`: one shared fetcher. It resolves the name itself, refuses
  loopback, private, link-local, multicast and other non-public addresses in IPv4, IPv6 and IPv4-mapped form, connects
  to the very address it checked, and repeats all checks for each redirect (at most five). The desktop app stays
  on the host the person agreed to. Headless `nuocad-mcp` can follow a redirect to another public host.
  Neither reads a `file:` address.
  The page's `connect-src` in the desktop app stays as it is.
- `site/privacy/index.html` changes in the same pull request (docs/deploy.md, "Legal pages").

### GitHub (point 3, after pull request #89)

`gh=<owner>/<repo>[@<branch, tag or commit>][:<path>]`

| Case | Short form |
|---|---|
| a repository that is one project | `gh=erik/bracket` |
| a project in a subdirectory | `gh=erik/parts:brackets/servo` |
| a `.nuocad` file | `gh=ungerik/NuoCAD:demos/ribs.nuocad` |
| on a branch | `gh=erik/parts@feat/wide:brackets/servo` |
| fixed to a commit | `gh=erik/parts@2798bbd6:brackets/servo` |

- `:` separates the path because a git branch name may contain `/` but never `:`, so nothing has to be guessed; git
  itself writes `<ref>:<path>`.
- For `ribs.nuocad` the whole link is 55 characters, against 95 with `url=` and the raw address. More important than the
  length: `url=` cannot open an unpacked project directory (several files, the storage plan's default), `gh=` can.
- Without a branch it means the repository's default branch, so such a link follows later changes. Copy Link offers
  "Always the newest" and "Exactly this version" (the commit).
- The storage branch's `GitHubBackend` loads public repositories without a token; its `parseParams` falls back to `main`,
  so the link code asks for the default branch first. GitHub allows few API requests without a token, so read the tree
  once by its API and the files from `raw.githubusercontent.com`.
- A private repository uses the reader's own connection to GitHub; without one, the page says it is private or missing.
- A repository with several projects shows the storage plan's chooser.

### The other storage options (point 4)

A link needs a place the *receiver* can read. Never include a token, a key or a password in an address you share.

| Storage | As a link? | Why |
|---|---|---|
| Browser's private storage | no | exists only in the author's browser |
| Local file or folder | no | a path on one computer; a link reaching into someone's disk is also a risk |
| Local git repository | no | same; push it and use `gh=` |
| S3-compatible store | with `url=` | the bucket's owner must allow nuocad.com to read the public object. Avoid signed addresses (`X-Amz-Signature`), which carry a temporary key. |
| Dropbox | perhaps, later | its shared links refuse cross-origin reads. Reading from `dl.dropboxusercontent.com` works by users' reports but is undocumented; the supported way needs an app sign-in. Test once the backend is there, then `dropbox=` |
| Google Drive | no | the permission the storage plan chose (`drive.file`) opens only files the reader picked; the wider one needs a yearly paid audit |
| OneDrive | no | its backend works through the reader's own Microsoft sign-in, and another person's file needs a wider permission |
| Other git hosts | with `url=` | where the host allows cross-origin reads; a short form like `gh=` when a backend exists |

For Drive, OneDrive and Dropbox the author can use a link with the file inside, or put the file on GitHub.

### Accounts (point 5, after sign-in exists)

- `/u/<username>/<design>`, or the same without `/u/` on a domain of its own (decision 8, the address of accounts, still
  open), opens the newest version. `…/<design>@<version>` is reserved for a fixed one; `@` is in
  no name.
- A missing design and a private one answer the same, so names of private designs cannot be probed.
- A renamed user or design leaves a redirect, and a freed user name is not given out again.
- The server answers these paths with the app's page; the app reads the path as its source. A path and a source after
  the `#` together are refused.
- A release address, if ever built, comes first: `/v/0.12.0/u/<username>/<design>`.

### Demos (point 7)

`#demo=<file name in demos/ without extension>`. These 27 names are public. Keep every name listed in
`tests/links/demos.json` working. Each gallery card has Copy Link.
Take over, Watch again and leaving work as today, and other sources get the same banner in their own words ("Playing
Bracket" rather than "Demo playing").

## Safety

- **The link is read as data.** One parser in `src/project/link.ts` (no interface code, so the page, the desktop app and
  `nuocad-mcp` share it) splits on `&` and `=` and percent-decodes. Not `URLSearchParams`, which turns the `+` of a file
  name into a space. The parser refuses a repeated key, two sources or an oversized source. An out-of-range
  playback option is ignored with a notice.
- **Tighter bounds than a file's:** a small zip can expand to the 512 MiB a file may hold. From `file=` at most 2 MiB of
  text and 64 MiB expanded. From `url=` the limits are 64 MiB and 256 MiB expanded.
- **An editable copy has no file handle.** Save asks where to keep it. The app shortens a name supplied in
  the link to 200 characters.
- **A way out when it hangs.** While a linked design opens or plays, the page counts from its own thread: after 10 seconds
  without an answer it shows "Still building…" with **Stop**, which reloads the page without the link. A link asks about
  unsaved work before it starts, for playing as well as for opening. Save that work first to keep it across a reload.
- **No loop of failure.** The page keeps a checksum of the link in `sessionStorage` until the editable design opens
  or the person leaves the view or replay. A reload that finds the same checksum asks before trying again.
- **While loading.** A design, demo or recording opened later takes precedence. Going Back gives up the link in the
  address bar. An editable copy can still open if replacement has already begun. The checks for unsaved work still apply.
- **The address after opening.** The page removes the link on the first edit, when another design takes its place
  or when the person leaves the view or replay. Pasting a link into an open tab (`hashchange`) works like a fresh visit.

## Agents

| A person | An agent (MCP) |
|---|---|
| Copy Link… | `doc.link` makes a link to the current design or a named demo and reports its length and what it left out. |
| File › Open Link… | `doc.open_link` takes a link or HTTPS file address and reports the name, revision and warnings. |

- Only the person can choose **Include my session**. It can disclose private voice notes, clicks, views and
  export history to anyone with the link, so agents have no such option.
- The open tab asks about unsaved changes and reports `Conflict` if the person declines. Headless `nuocad-mcp`
  has no interactive view, so it cannot play demos or follow view and play modes. It refuses demo links and opens
  files as editable copies, listing skipped options in `left_out`. A change to the open design during a download
  returns `Conflict` and keeps that design.
- **An agent must not type a long link.** One wrong character can break the file. For design links over 500
  characters the app shows Copy Link and the headless server writes a small `<design>.link.html` page.
  The page never replaces the design's own file. The chat view's "Open in NuoCAD" button and the plugin's
  design skill ending with a link are still planned.

## Steps, in order

Each lands with its tests, a changelog section and, for a new command, a recorded session or the reason it has none.

- **L1. Reading links: demos and files (points 1 and 7).** The parser, `demo=`, `file=`, the bounds, the way out when it
  hangs, `hashchange`, `mode=edit` and `mode=play` with the playback options; `playDemo` made to play any design. Tests:
  every refusal; every demo's link; a cut link at several lengths; a stalled runtime; unsaved work kept; the kept old
  links (`tests/links/`). Measure the browsers' length limits. *Try it:* open `#demo=ribs&loop`.
- **L2. Making links.** Copy Link… in File and in the gallery, the length advice, the result's volume and bounds in the
  file's manifest, `doc.link` and `doc.open_link`. The chat's "Open in NuoCAD" button is still pending.
  *Try it:* send yourself a link.
- **L3. Another address (point 2).** The browser's fetch and question, the shared guarded fetcher, the privacy page.
  Tests: a local server for size, time and redirects; the address check against a table of private addresses.
- **L4. Viewing and presenting (point 6).** `mode=view`, `ui=none`, `cam=`; the replay's lock reused for a design at rest.
- **L5. The desktop app.** Open Link…, `nuocad://`, and links queued like files until the page is ready.
- **L6. GitHub (point 3)** and **L7. Dropbox, if the test passes (point 4):** after pull request #89.
- **L8. Accounts (point 5):** after sign-in and the server exist.

New code goes into files of its own where it can, because pull request #89 changes `src/ui/file.ts` too.

## Not in this plan

- Parameter values in a link; several designs in one link; embedding in other sites, unless decision 9 (embedding) says so.
- A link shortener: it needs a server, and accounts give short links.
- Preview pictures in chat apps: they read the page without the part after `#`. Accounts can have them; for demos a static
  page each could be added later.
