# Deploy: nuocad.com

nuocad.com serves the browser app from `main` as a static site, built to the hosting contract in ungerik/website's
README ("Hosting other projects"): one gzipped tar of `public/` per commit, uploaded over SSH, served by Caddy as the
files are. NuoCAD has no account server. File › Open… and Save As… offer the Browser Workspace (OPFS by default),
local files, local folders in Chromium-based browsers, and external services. For local files the app uses the File
System Access API where available and a download and file input elsewhere. Visitors can sign in directly with
Dropbox, Google Drive or OneDrive, use a personal access token for GitHub or supply keys for S3.
The site's manifest is `deploy/hosted/nuocad.json` in ungerik/website (Kind `static`).

## What runs

`.github/workflows/deploy.yml`, on every push to `main`:

- **solver** and **kernel**: the sketch solver's file and the kernel module, for the jobs below. Of the module only a
  published one will do, because the app links its release; the job waits up to 15 minutes for it.
- **tested** and **checks**: **tested** asks `scripts/checked-already.sh` whether the newest `docs-check` run of the pull
  request's last commit passed on the same files and the same WebAssembly files with their licence texts
  ([release.md](release.md#what-the-merge-does)). If so, **checks** is skipped; otherwise it runs the full check lane
  (`scripts/test.sh --all`) over eleven runners at once (`.github/workflows/checks.yml`, which `docs-check` runs on pull
  requests too), after two that get the sketch solver's file (`.github/workflows/sketch-solver.yml`: from its release, or
  built from the sources) and the kernel module (`.github/workflows/kernel-module.yml`). A pull request takes the published
  module first and builds it only when none is published; here only a published one will do. The builds run beside it, but
  nothing is published and nothing goes up unless all of it passed.
- **build**: `bun install --frozen-lockfile`, then `scripts/build-release.sh "$GITHUB_SHA" release.tar.gz`, which builds the
  app into `public/`, copies nuocad.com's legal pages from `site/` beside it (refusing a page or file there, dotfiles aside,
  that would replace a file of the build), checks that `index.html`, `licences.txt`, `favicon.ico`, `oauth-callback.html` and
  the legal pages are there, that `licences.txt` links the source archives' release and the kernel module's and carries the
  written offer of source (below), that every file `index.html` loads is in the build, below `/assets/` (or `licences.txt`),
  that the tar holds only plain files and directories and stays under the host's 100 MB, writes the kernel module's file a
  second time compressed with Brotli at its highest level (`scripts/lib/brotli.ts`, checked to decompress to the same bytes),
  and writes the tar. It is kept as the workflow artifact `release`.
- **sources**, only while the source archives' release (below) is not public with every file as pinned (a missing
  release, a draft, an upload that broke off, or a file with other bytes, by the SHA-256 GitHub reports for it):
  publishes it, or completes and publishes the one an earlier run left unfinished, uploading only the files it lacks.
  The build job fetches the archives for it, only while deploys are on; an error from GitHub's API fails the run rather
  than counting as missing. It holds `contents: write` and runs no repository code; it publishes only the archives the
  commit's own `licenses/sources.txt` names (read from the commit, not taken from the build job), each checked against
  the hash pinned there, and ends only once the release is public and complete.
- **version**, **package** and **publish**: when `VERSION` names a version not published yet, `.github/workflows/package.yml`
  builds and checks the package and `.github/workflows/publish.yml` publishes it as the version's GitHub release
  ([release.md](release.md)).
- **desktop**: starts `.github/workflows/desktop.yml` on the version's tag when the version was just published, and also on a
  later or repeated deployment when that release lacks desktop files or was never marked as the latest (unless a higher
  version already is); a run of its own that adds the desktop apps to that release. The site does not wait for it.
- **deploy**, after all of these but **desktop**, a separate job that holds the deploy key and runs no repository code:
  `ssh deploy-nuocad@$DEPLOY_HOST release $GITHUB_SHA < release.tar.gz`, with host key checking on against
  `DEPLOY_KNOWN_HOSTS`. A re-run of a run (attempt 2 or later) uploads only while its commit is still the head of
  `main`, so re-running an old failed run does not put an older commit back; going back is `rollback` (below).

The workflow runs one job sequence at a time (`concurrency: deploy-nuocad`). Up to 100 pushes can wait
(`queue: max`). A new push leaves a running upload and earlier queued pushes in place. A re-run joins the same queue.

**version**, **package**, **sources**, **publish**, **desktop** and **deploy** run only while the repository variable
`NUOCAD_DEPLOY` is `true`; until then a push to `main` builds the release and stops there. The deploy secrets live in the
GitHub environment `production`:

| Secret | What |
|---|---|
| `DEPLOY_SSH_KEY` | The private half of the deploy key, ed25519 without passphrase, made for nuocad alone. Its public half is in `~deploy-nuocad/.ssh/authorized_keys` on the server, restricted to the forced command (ungerik/website's README, "Installing a project's deploy key"). |
| `DEPLOY_HOST` | The server's address. |
| `DEPLOY_KNOWN_HOSTS` | The server's host key line(s), as `ssh-keygen -F <host>` prints them, checked against the server by hand. |

To build a release by hand: `scripts/build-release.sh "$(git rev-parse HEAD)" release.tar.gz` (offline, a few
seconds; half a minute more when OpenCascade's file is new, whose Brotli copy is then kept in `node_modules/.cache/`). To check a build as a visitor gets it, serve the build directory with a static file server that has no
fallback to `index.html` (Caddy has none), at a port other than nuocad-bridge's 8765.

## What the host serves

- `/index.html`, `/licences.txt`, `/favicon.ico` (the icon of the legal pages, which link none) and the legal pages
  `/legal-notice/` and `/privacy/` (each a directory's `index.html`, so Caddy redirects the address without the slash
  to it), revalidated on every request.
- `/assets/*`: every other file, its name carrying a hash of its content (the scripts, the worker, the stylesheet, the
  fonts, `nuocad-kernel-*.wasm`, `nuocad-sketch-*.wasm`, the demos' `.nuocad` files and pictures). The manifest's
  `ImmutablePaths` is `["/assets/*"]`: cached for a year, and carried into the next release so a page opened before a
  switch can still load them.
- `/assets/nuocad-kernel-*.wasm.br`: the kernel module's 22.9 MB as Brotli at its highest level, 5.2 MB. A host that sends
  the `.br` file beside a file (Caddy's `file_server` with `precompressed br`) answers the `.wasm` address with it. A
  host that compresses for each visitor has time for a low level only: 7.3 MB. Measured with the kernel NuoCAD had before, at 20 Mbit/s
  the first solid could be built a second earlier (`scripts/bench-startup.ts`: 3.0 instead of 4.0 s). Without that setting
  the file is only unused, and a browser that does not take Brotli gets what it got before.
- `/oauth-callback.html`: where Dropbox, OneDrive and Google Drive send a visitor back who signed in
  (`src/ui/cloudSignIn.ts`). The address `https://nuocad.com/oauth-callback.html` is registered at all three, so the page
  stays at that path. It hands the answer to the open app and sends nothing to the server beyond the request for the page
  itself. For Dropbox and OneDrive that request's address holds a one-time code that is useless without the secret the
  app keeps, and the host keeps no access log. Google Drive's answer is an access token for an hour; it stands after the
  `#`, which a browser never sends to a server.
- The app needs no cross-origin isolation headers. A visitor can open a [design link](design-links.md) to
  another site, turn on Agent access or the Local bridge (nuocad-bridge on `127.0.0.1`), use a Hugging Face
  Space or Endpoint for Vectorize (Preferences › Compute & MCP), or choose a storage provider in Open… or
  Save As…. Save uses that provider again. nuocad-bridge allows `https://nuocad.com` by
  default, so Agent access and the Local bridge work from the live site with no config file. The bridge still asks
  for its pairing code and token (docs/compute-bridge.md, "Security model"). A config file that sets its own
  `allowedOrigins` must list `https://nuocad.com` too.

## S3 bucket settings

For the origin serving the app, allow the signed requests to list, read and write objects (`GET`, `HEAD`, `PUT`).
Include `if-match` and `if-none-match` among the allowed request headers in the bucket's CORS rules and expose
the `ETag` response header. NuoCAD uses it to detect another writer's changes. If the header is hidden, it tries
the bucket listing. If neither gives a revision after a save, NuoCAD warns that the next Save cannot check for changes.
Save keeps the original bucket and endpoint. Use Save As… to switch. The [desktop app](desktop/reference.md#storage-hosts)
can reach only the listed providers.

## The source archives

The app ships OCCT under the LGPL 2.1, which asks for its source beside the program (NOTICE). It is in one file, NuoCAD's kernel module, and its source at two places:

- **The kernel module's release,** `kernel-<name>`, has the module and one archive with everything that builds it,
  `nuocad-kernel-<name>-source.tar.gz` ([kernel-api.md](kernel-api.md#publishing-a-module)). `licences.txt` links both.
- **OCCT as its authors publish it,** the archive `licenses/sources.txt` pins. The rest of this section is about it.

nuocad.com does not carry the archives in each release, as the host takes 100 MB per upload: what `licenses/sources.txt` pins
is the assets of one GitHub release of ungerik/NuoCAD per version of `licenses/sources.txt`, tagged `lgpl-sources-<first 12 hex of its SHA-256>`
(`scripts/lgpl-sources.sh tag`), and the app's `licences.txt` (Help › Licences and source) links that release and
each archive (`vite.config.ts`). The tag changes only when that file does, so its archives are uploaded once per
library update, not per deploy. The release is not marked latest, so the repository's latest release stays the newest
version that has its desktop apps. `scripts/lgpl-sources.sh fetch <dir>` and `verify <dir>` fetch and check them by hand.

Those links are LGPL 2.1 section 6(d)'s route ("offer equivalent access to copy the above specified materials from
the same place"), but from another site than nuocad.com. So nuocad.com's `licences.txt` also carries section 6(c)'s
route below them: a **written offer** from Erik Unger, valid for at least three years after the last day nuocad.com
serves NuoCAD with those versions of the libraries. It is open to anyone who received NuoCAD from nuocad.com and gives
the complete corresponding source of the LGPL library in it, including any changes made for NuoCAD, for no more than
the cost of the distribution. Requests go to contact@unger.software (the address of the legal notice), naming the
source releases' tags (`vite.config.ts` `sourceOffer`). The offer binds nuocad.com's operator, so only nuocad.com's
release carries it: the `nuocad-licences` plugin adds it when `VITE_LEGAL_LINKS` is `nuocad.com`, and
`scripts/build-release.sh` refuses a release without it. Keep the archives' release available for those three years
too: deleting an old `lgpl-sources-*` or `kernel-*` release leaves the offer to be met by hand.

A host other than nuocad.com builds with `bun run build:distribution` (README, "Notices"), which puts the archives,
the kernel module's among them, beside `licences.txt` in `sources/` and carries no offer: that host distributes the source itself.

The desktop app links both releases (`kernel-<name>` and `lgpl-sources-<hash>`). Its download sits on the same
repository's releases, LGPL 2.1 §6(d)'s "same place". The two source releases are published and checked separately:

- `kernel-<name>` is published by hand from `main` with `scripts/kernel/publish.sh --publish` after every merge that
  changes it (no workflow publishes it), and checked before every deploy and release by `kernel-module.yml`
  (`published: true`), which verifies that both the module and its source archive are public and match `SHA256SUMS`.
- `lgpl-sources-<hash>` is published automatically on a push to `main` by `deploy.yml`'s `sources` job before it calls
  `publish.yml`, which checks that it is public with every pinned file before
  [publishing the version](release.md).

Every desktop version still downloadable keeps both releases in use, not only the latest one. Electron's own LGPL libraries
(FFmpeg, Blink's parts from WebKit and KHTML) are not in these archives: the desktop app's `licences.txt` makes a written
offer for them instead (`electronNotice` in `vite.config.ts`).

## Legal pages

nuocad.com has its own **legal notice** (`/legal-notice/`, the operator's Impressum under § 5 ECG and § 25 MedienG)
and **privacy policy** (`/privacy/`), two plain HTML pages in `site/` that `scripts/build-release.sh` copies into the
release beside the app; they load nothing from elsewhere, and the host serves them revalidated like every file outside
`/assets/`. The app's Help menu links both, Help › About NuoCAD shows them too, with the copyright (© Erik Unger), a
link to the licence and the source on GitHub. Only nuocad.com's release holds the pages and sets the links:
`scripts/build-release.sh` builds with `VITE_LEGAL_LINKS=nuocad.com`, and `src/ui/main.tsx` sets them
(`src/ui/about.ts`) only then. The desktop app, which the same operator distributes, links the site's pages
(`https://nuocad.com/...`, opened in the browser): `scripts/electron-package.ts` builds with `VITE_EDITION=desktop`.
Any other build (`bun run build:distribution`, the dev server) and an embedding app have their own operator and show
none; whoever hosts such a build links legal pages of their own.

The privacy policy says what the site and the app do: the host keeps no access log and the site sets no cookies;
designs stay on the visitor's computer unless saved to an external provider, copies of designs with unsaved changes are
kept in the browser's IndexedDB until saved, replaced or discarded (and can be turned off in Preferences › General),
preferences are in the browser's localStorage, voice notes are saved in the design, nuocad-bridge on `127.0.0.1` is
reached only when the visitor turns it on, a Vectorize service or external storage provider (GitHub, Dropbox, Google
Drive, OneDrive, S3) receives data only when the visitor chooses one (with sign-ins and API tokens kept in memory unless
explicitly remembered in browser storage), and another site is reached only for a design a link names there, after asking
(GitHub's file server without). While a link opens, the tab keeps a short checksum of it in session storage so it
can ask before retrying a link that made the tab stop responding. It clears the checksum when the design opens
for editing or the visitor leaves the view or playback.

The desktop app keeps preferences and its kept copies of unsaved designs in its own data folder. The main process keeps the compute token and any
remembered storage credentials. It uses the system keychain for encryption when available and otherwise
an owner-only file (`src/electron/secrets.ts`). The page reads storage credentials back to call the providers.
This computer runs nuocad-bridge's programs, and automatic updates check GitHub Releases without sending an install id. A change to
any of that (a feature that sends data off the computer, a
third-party resource, an access log, an account) changes `site/privacy/index.html` in the same change.

## Unported placeholders and visitor wording

Controls and commands whose upstream feature NuoCAD has not ported yet stay visible in local development (`bun run dev`,
when `SHOW_UNPORTED` / `import.meta.env.DEV` is true): each placeholder carries the `.unported` amber highlight, a
tooltip explaining why it is unavailable, and a message in the viewport's status chip on click. Every production build
(`vite build`, `bun run build:distribution`, `bun run build:lib`, and `scripts/build-release.sh`) folds `SHOW_UNPORTED`
to `false` and compiles those placeholders, unported ribbon/S-box commands, and empty panels out of the bundle.
`scripts/lib/check-unported-bundle.sh` checks a bundle's JS assets for them: `scripts/test.sh`'s app build runs it on a
plain build, and the release fixture in `scripts/tests/run.sh` on nuocad.com's release.

For unported-capability messages that remain reachable on ported features (such as refused formula expressions, Measure
distances, Emboss round faces, or command-line refusals), the default wording is developer wording (`src/ui/unported.ts`,
naming the ledger state or command), while nuocad.com's release shows plain visitor wording (`src/ui/unportedVisitor.ts`),
set in `src/ui/main.tsx` under the same `VITE_LEGAL_LINKS` test as the legal links (the desktop app's GitHub release
build, `VITE_DESKTOP_RELEASE=github`, sets it too) so every other build tree-shakes it out. A new "not ported" text in
`src/ui` gets a key in both tables, read through `unported()` when shown. The refusals agents get (MCP and command
errors in `src/ops/`) stay precise everywhere.

## Rollback

```sh
ssh deploy-nuocad@<server> rollback   # current ↔ previous; a second rollback switches forward again
ssh deploy-nuocad@<server> status     # the releases kept: the last five, the current and the previous one
```

With the deploy key, by hand, as the contract has it. A rollback carries no files: a page opened on the release rolled
back from can miss a hashed file it loads afterwards, and a reload fixes it. To pause deploys, set `NUOCAD_DEPLOY` to
anything but `true`.

## Later: the service release

The account server (`server/`, its own branch) turns this into a service release: `scripts/build-release.sh` adds
`bin/server` (linux/arm64, static, the commit stamped in) next to `public/` with its checks, the build job sets up Go
and needs the server's tests, the tar is `public bin`, and the manifest's Kind becomes `service` with `/api/*`
proxied. Everything else here stays.
