# Versions and releases

## Where the version is

**`VERSION`**, at the repository's root, holds NuoCAD's version: `X.Y.Z` on one line, without a `v` (npm and the desktop
app's updater read it so). The git tag and the GitHub release carry the `v`: `vX.Y.Z`.

- **Everything NuoCAD shows is compiled in from that file**, through `src/version.ts`: the app bar, Help › About NuoCAD,
  the MCP tutorial, `--help` and `--version` of `nuocad-mcp` and `nuocad-bridge`, and what the MCP servers and
  `/v1/health` report. Builds and tests take the file through a Vite plugin (`scripts/lib/viteVersion.ts`), which stops
  on a file that holds no plain version. `scripts/electron-package.ts` gives the packaged desktop app the same version.
- **`package.json` repeats it**, because npm needs the field to pack the tarball. `tests/version.test.ts` fails while the
  two differ.
- **The package's workflow** (`.github/workflows/package.yml`) refuses to build any version but the file's.
- **The agent plugin has a version of its own** (`plugins/nuocad/`): the published release it installs, so it stays
  behind until it is moved (below).

## Every merged pull request is a version

*(Owner, 2026-12-27.)* Each pull request merged into `main` gets a version of its own, and the merge publishes it: the
GitHub release with the package, then nuocad.com, then the desktop apps. Nobody pushes a tag.

**While a pull request is open** it leaves `VERSION` and `package.json` alone, since several open ones would all take the
same number, and adds its section at the top of `CHANGELOG.md`, headed `## Unreleased: <what it brings> (<date>)`.

**The merge gives it the number**, as the last commit on its branch:

1. Take in `main`.
2. Raise the version: the next minor one for something new, the next patch for fixes and internal changes. With `0.2.0`
   as the example:

   ```bash
   echo 0.2.0 > VERSION
   npm version "$(cat VERSION)" --no-git-tag-version   # package.json's copy
   ```

3. Head the changelog's new sections: above the first, `## v0.2.0 (<date>): <what it brings>`. When there are several
   (pull requests merged without a version), each goes from `##` to `###`, as under `v0.1.0`.
4. Wait for the checks, then merge. A change to the desktop app's build is worth a run of the release workflow on the
   branch before: `gh workflow run release.yml --ref <branch>` builds and checks everything and never publishes (it
   requires a published kernel module for the branch's sources).

The `merge-pr` skill does this by the settings in `.ship-request.json`: a version per pull request, no tag and no release
of its own, as the merge makes both, and the merged branch deleted.

## What the merge does

The `deploy` workflow ([deploy.md](deploy.md)) runs once for each push to `main`, one after the other, none left out:

1. the site's build, the package's build and check, and the full checks, side by side, on the published kernel module. A merge
   that changed the kernel's sources waits here up to 15 minutes for their module
   ([kernel-api.md](kernel-api.md#publishing-a-module)): publish it right after the merge. After that it fails: publish it, then
   re-run the failed jobs.

   The checks are left out when they passed on the pull request for the very same files (`scripts/checked-already.sh`), which is
   the case when its last commit held all of `main`, its last run passed, and the kernel module was published before that run.
   So they do run again after a change of the kernel: the published module is a few bytes different from the one the pull
   request built and tested. Nothing below happens before the checks passed in one of the two places;
2. the LGPL source archives' release, when `licenses/sources.txt` changed;
3. **the version**, when `VERSION` names one that is not published: `.github/workflows/publish.yml` publishes the GitHub
   release with the package, which also makes the tag on the merged commit;
4. the site, after the version: its MCP tutorial links the tarball of the version it was built with
   (`releases/download/vX.Y.Z/nuocad-X.Y.Z.tgz`), which must be there by then;
5. **the desktop apps**, beside the site and in a run of their own, `desktop`, on the version's tag
   (`.github/workflows/desktop.yml`). It builds them on macOS, Windows and Linux, puts them on the version's release and then marks
   that release as the latest. The signing secrets are in
   [desktop/howto.md](desktop/howto.md#how-to-cut-a-signed-desktop-release-on-github).

**The desktop apps come later than the site** *(Owner, 2027-01-01)*, mostly by a few minutes. GitHub often has no macOS runner and
gives the job up after 15 minutes, which used to stop the whole deployment. Now `.github/workflows/desktop-retry.yml` starts
it again, up to ten attempts, and neither the site nor the next version waits. Until the apps are there, `releases/latest` stays at the
version before, so the download links and installed apps always find a complete set. A version whose desktop build is broken
keeps its package and its site, and the next version brings the apps.

The checks and site build also run when `NUOCAD_DEPLOY` is off. Publishing and deployment require it to be
`true`. If `VERSION` is already published, the run warns and deploys only the site.

**When a step fails,** nuocad.com stays as it was. For a fault outside the commit, re-run the failed jobs. Otherwise merge
a fix, with the next version: a number whose release was not published is skipped, and a draft it left goes with
`gh release delete v0.2.0`.

**A draft takes the current build.** If an earlier attempt left a draft for this version, the workflow targets
the current commit and replaces the draft's files. An existing tag must point at that commit.

**A published package is never replaced.** A repeat upload must match the published bytes. The plugin's lockfile
pins the tarball's hash. Release a new patch for changes.

**By hand,** a tag `v` and the file's version, pushed to a commit, publishes that commit the same way, after the full
checks (`.github/workflows/release.yml`). It is for repairs only, such as publishing a version while deploys are off. The
desktop apps of a published version alone: `gh workflow run desktop.yml --ref vX.Y.Z -f publish=true`.

## Moving the agent plugin to a version

The plugin installs a published version, so it moves in a later pull request, which has a version of its own like any
other: when the plugin should get what a version brings, not after each. Run `scripts/plugin-runtime-lock.sh 0.2.0` with
Node 20 first on `PATH`, and update the released version named in `README.md`, `plugins/nuocad/README.md` and
`plugins/nuocad/PRIVACY.md`. Node 20 is the oldest the plugin supports: under a newer one npm may lock a package that
no longer runs on it.

When the MCP SDK changes between versions, rerun the script with
the version in `plugins/nuocad/package.json` and Node 20 first on `PATH` (see `tests/agent-plugin.test.ts`), and
update the SDK version in `plugins/nuocad/README.md`. `@modelcontextprotocol/server` is bundled into `nuocad-mcp`
inside the release tarball rather than listed in `plugins/nuocad/package.json`, so bumping it needs a `NOTICE` update
and a new version rather than a lockfile refresh.
