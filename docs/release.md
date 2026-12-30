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
- **The release workflow** (`.github/workflows/release.yml`) refuses to publish any version but the file's.
- **The agent plugin has a version of its own** (`plugins/nuocad/`): the published release it installs, so it stays
  behind until it is moved (below).

## Every merged pull request is a version

*(Owner, 2026-12-27.)* Each pull request merged into `main` gets a version of its own, and the merge publishes it: the
GitHub release with the package and the desktop apps, then nuocad.com. Nobody pushes a tag.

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

1. the full checks, and the site's build, on the published kernel module. A merge that changed the kernel's sources stops
   here until their module is published ([kernel-api.md](kernel-api.md#publishing-a-module)): publish it, then re-run the
   failed jobs;
2. the LGPL source archives' release, when `licenses/sources.txt` changed;
3. **the version**, when `VERSION` names one that is not published: `.github/workflows/release.yml` checks the package,
   builds the desktop apps, and publishes the GitHub release once every file is on it, which also makes the tag on the
   merged commit. The desktop app's signing secrets are in
   [desktop/howto.md](desktop/howto.md#how-to-cut-a-signed-desktop-release-on-github);
4. the site, after the version: its MCP tutorial links the tarball of the version it was built with
   (`releases/download/vX.Y.Z/nuocad-X.Y.Z.tgz`), which must be there by then.

The checks and site build also run when `NUOCAD_DEPLOY` is off. Publishing and deployment require it to be
`true`. If `VERSION` is already published, the run warns and deploys only the site.

**When a step fails,** nuocad.com stays as it was. For a fault outside the commit, re-run the failed jobs. Otherwise merge
a fix, with the next version: a number whose release was not published is skipped, and a draft it left goes with
`gh release delete v0.2.0`.

**A draft takes the current build.** If an earlier attempt left a draft for this version, the workflow targets
the current commit and replaces the draft's package and desktop files. An existing tag must point at that commit.

**A published package is never replaced.** A repeat upload must match the published bytes. The plugin's lockfile
pins the tarball's hash. Release a new patch for changes.

**By hand,** a tag `v` and the file's version, pushed to a commit, publishes that commit the same way, after the full
checks. It is for repairs only, such as publishing a version while deploys are off.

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
