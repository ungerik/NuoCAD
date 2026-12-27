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
- **The release workflow** (`.github/workflows/release.yml`) refuses a tag that is not `v` and the file's version.
- **The agent plugin has a version of its own** (`plugins/nuocad/`): the published release it installs, so it stays
  behind until step 7 below.

Only a release changes the version. A pull request for a feature or a fix leaves `VERSION` and `package.json` alone and
adds its section at the top of `CHANGELOG.md`: the sections above the last release's heading are what came after it.

## Why the tag comes before the merge

Every push to `main` deploys nuocad.com, and the MCP tutorial there links the tarball of the version it was built with
(`releases/download/vX.Y.Z/nuocad-X.Y.Z.tgz`). A new version merged before its release is published makes that link a 404
until it is. So the release is tagged and published from its pull request's branch, and merged afterwards.

## Making a release

1. **Check `main`.** The release workflow publishes nothing until the LGPL source archives' release for the commit's
   `licenses/sources.txt` is public. The `deploy` workflow makes it on a push to `main`, while the repository variable
   `NUOCAD_DEPLOY` is `true` ([deploy.md](deploy.md)). On an up-to-date `main`, this prints its tag:

   ```bash
   gh release view "$(scripts/lgpl-sources.sh tag)" --json tagName,isDraft --jq 'select(.isDraft | not) | .tagName'
   ```

   So a change to `licenses/sources.txt` is merged and deployed before the release's branch is cut, never on that branch.
2. **Bump on a branch.** With `0.2.0` as the example:

   ```bash
   git fetch origin && git switch -c release-0.2.0 origin/main
   echo 0.2.0 > VERSION
   npm version "$(cat VERSION)" --no-git-tag-version   # package.json's copy
   ```

3. **File the changelog.** Above its first section, add `## v0.2.0 (<date>): <what it brings>`. Each section from there
   down to the last release's heading goes from `##` to `###`, as under `v0.1.0`.
4. **Open the pull request and wait for its checks. Do not merge it yet.** They leave out the package check and the desktop
   builds, so also run the release workflow on the branch by hand, which builds and checks everything and never publishes:
   `gh workflow run release.yml --ref release-0.2.0`.
5. **Tag the pull request's last commit** and push the tag:

   ```bash
   git tag "v$(cat VERSION)" && git push origin "v$(cat VERSION)"
   ```

   The `release` workflow checks that commit again, builds the package and the desktop apps, and publishes the GitHub
   release once every file is on it. The desktop app's signing secrets are in
   [desktop/howto.md](desktop/howto.md#how-to-cut-a-signed-desktop-release-on-github).
6. **Check the link, then merge** with "Create a merge commit": squashing would leave the tagged commit out of `main`'s
   history.

   ```bash
   curl -fsIL "https://github.com/ungerik/NuoCAD/releases/download/v$(cat VERSION)/nuocad-$(cat VERSION).tgz" -o /dev/null && echo published
   ```

   When `main` moved meanwhile, merge it into the branch first; its new changelog sections go above the
   release's heading. The tag stays where it is.
7. **Move the agent plugin to the release**, in a pull request of its own: run `scripts/plugin-runtime-lock.sh 0.2.0` with
   Node 20 first on `PATH`, and update the released version named in `README.md`, `plugins/nuocad/README.md` and
   `plugins/nuocad/PRIVACY.md`. Node 20 is the oldest the plugin supports: under a newer one npm may lock a package that
   no longer runs on it.

   When the MCP SDK, `replicad`, `replicad-opencascadejs` or `planegcs` changes between releases, rerun the script with
   the version in `plugins/nuocad/package.json` and Node 20 first on `PATH` (see `tests/agent-plugin.test.ts`), and
   update the SDK version in `plugins/nuocad/README.md`. `@modelcontextprotocol/server` is bundled into `nuocad-mcp`
   inside the release tarball rather than listed in `plugins/nuocad/package.json`, so bumping it needs a `NOTICE` update
   and a new release rather than a lockfile refresh.

**When the workflow fails before it publishes,** `main` and nuocad.com are as they were. For a fault outside the commit,
re-run the failed jobs. Otherwise delete the tag (`git push --delete origin v0.2.0 && git tag -d v0.2.0`) and the draft
release if there is one (`gh release delete v0.2.0`), fix the branch and go on from step 5.

**A published version is never replaced:** the plugin's lockfile pins its tarball's hash, and installed apps have updated
to it. Release the next patch version instead.
