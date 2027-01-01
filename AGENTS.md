# AGENTS.md

# Plans

Before planning or designing a feature, read `docs/plans/README.md`: the index of every plan, in the words a request
would use. An idea is often the next part of an existing plan; extend that plan rather than start a new file.
Its second table, "Research and decisions outside this folder", points at what was already researched and decided in
`docs/design.md` and the other long documents: read the sections it names for the request's topic before writing.
A section marked *(Decided <date>)* binds a new plan; a plan that departs from it lists the departure as an open
decision for the owner, and a plan cites the research it builds on.

# Agent parity

Every feature a user can reach in the UI is reachable by an agent through MCP. A change to the design is a command in
the registry (`src/ops/commands/`), which `read` and `execute` expose: the UI calls that command and never changes the
design around it. What the user sees or points at (cameras, the selection, highlights, pictures) goes through the view
tools (`src/mcp/view.ts`). A feature that can't be offered to agents yet says so in its plan and in `TODOS.md`, with
the reason.

# Versions

Every merged pull request is a version of its own, which the merge publishes and deploys (`docs/release.md`). The `VERSION`
file holds NuoCAD's version and `package.json` repeats it. The number is given when the pull request is merged, as the last
commit on its branch. Until then it leaves both alone, whatever a skill says (gstack's `/gstack-ship`: Step 12 with
`--keep-current`), as open pull requests would all take the same one, and adds its section at the top of `CHANGELOG.md`.
Push no tag: publishing makes it.

# Secrets

The repository is public. No client secret, token or key of a storage provider or any other service goes into a file of
it, a commit message, a pull request or a test: `tests/secrets.test.ts` looks for them, also in files not committed yet, so
run it before committing work on sign-ins. Secrets of this computer go into `.env.local`, which git ignores, and those a
release needs into the repository's secrets. A client ID is public. A secret that was pushed is replaced at its provider;
taking it out of the history is not enough.

# Reviews

A branch gets at most 10 review rounds, counted over every review tool together (`/code-review`, `/gstack-ship` and any
other). gstack has no limit of its own and asks for another round after every fix. After the tenth round, fix only what
loses data, affects ordinary parts or is worse than on `main`, list the other open findings in `TODOS.md` with how to
reproduce them, run the full tests, and push without another review. The pull request says that the last fixes were not
reviewed and which findings stay open. Merging then waits for the owner, and so do more rounds.

# Porting solidcraft

Start every port iteration with upstream's roadmap diff since the ledger pin (`ROADMAP.md` and
`docs/roadmap-detail.md`) for a first impression of what moved, then follow
`docs/solidcraft-porting-guide.md` §13.3–13.4.

For every port iteration of solidcraft to NuoCAD note the solidcraft git commit hash in the CHANGELOG.md
to mark what version was ported and what needs to be ported when a newer solidcraft version is pulled.

Reference screenshots and clips of upstream's real app, for a feature ported or to be ported, come from
`scripts/solidcraft-capture.py` and a shot file in `scripts/solidcraft-shots/`; the steps are in
`.claude/skills/solidcraft-capture/SKILL.md`.

## Testing

- `bun install --frozen-lockfile` once (network), `scripts/kernel/sketch-file.sh` (network, or cargo with rustup) and
  `scripts/kernel/fetch.sh` (network; where no module of the sources is published, `scripts/kernel/dev.sh release`, which
  needs Docker), each once and again after a change of the sketch solver's or the kernel module's sources, then
  `scripts/test.sh --all`: type check, vitest, app and desktop release builds, doc checks, fixtures; no cargo, no network.
- Lanes: `bun run check` (tsc), `bun run test` (vitest, `tests/**/*.test.ts`), `scripts/test.sh --docs`, `scripts/test.sh --fixtures`, and optional `scripts/test.sh --bench` (BenchCAD STEP-comparison cases, run for changes to `src/kernel/` or `src/ops/replay.ts`).
- While working, `scripts/test.sh --affected` runs only the vitest files that the branch's changes can affect, committed or
  not (`--since HEAD`: only what is not committed yet; `--list`: only names them), and the whole suite when it cannot tell.
  It is no check before a pull request: `scripts/test.sh --all` still is. It cannot see which files a test opens by path:
  `tests/affected.ts` lists those, so a test that comes to open another file gets it added there.
- The app and the tests run on the kernel module and the sketch solver, both built from `kernel/`, which has lanes of its
  own: `scripts/test.sh --kernel` runs every executable `scripts/kernel/lane-*.sh`, and each runs by itself too. The kernel
  module's, `lane-occt.sh`, needs Docker and, once, the network. Run it for a change to `kernel/` (but `sketch/`,
  `sketch-curves/` and `wasm-sketch/`), `src/kernel/client/`, `src/kernel/generated/`, `src/kernel/keeps.ts`,
  `src/kernel/kernel.ts`, `src/kernel/operations.ts`,
  `src/kernel/meshbody.ts`, `src/kernel/module.ts`, `src/kernel/types.ts`, `scripts/kernel/` (but `scripts/kernel/sketch/`, `lane-sketch.sh`, `sketch-build.sh`,
  `sketch-file.sh`, `newest.sh`, `fetch.sh` and `solver-source.sh`), `licenses/sources.txt`, `tests/kernel-gate/`, `tests/shards.ts`,
  `tests/shard-times.ts`, `tests/shard-runner.ts`, `tests/shard-sequencer.ts` or `tests/kernel-module/`. CI runs it in
  `.github/workflows/kernel-occt.yml`, after a merge only when it did not pass on the pull request for the same files; `.github/workflows/kernel-newest.yml` reports
  weekly on OCCT's newest release, and `.github/workflows/kernel-source.yml` builds the module from its source archive, after a
  merge and by hand, not on pull requests.
  *(Owner, 2026-12-31.)* The kernel module and the sketch solver's file are parts of the product: after a merge that changes
  one of them, publish it from `main` without asking, at once: the deployment waits up to 15 minutes for the module, then its
  failed jobs have to be re-run (`docs/kernel-api.md`, "Publishing a module"; `kernel/README.md` for the solver's file).
- The sketch solver's lane, `scripts/kernel/lane-sketch.sh`, is for changes to `src/sketch/`, `kernel/sketch/`,
  `kernel/sketch-curves/`, `kernel/wasm-sketch/`, the sketch requests in `kernel/api/`, `kernel/rust-toolchain.toml`, `kernel/Cargo.toml`,
  `kernel/Cargo.lock`, `kernel/xtask/src/types.rs`, `src/kernel/client/sketch.ts`, `src/kernel/generated/sketch.ts` or `sketch.schema.json` there, and
  for changes to what a replay hands a solver (`lastSolved` in `src/ops/replay.ts`). It needs cargo with rustup and network
  access on the first run. For all of these but the last, and for changes to `scripts/kernel/lane-sketch.sh`,
  `scripts/kernel/solver-source.sh`, `scripts/kernel/sketch-build.sh`, `scripts/kernel/sketch/` or the workflow, CI runs it in
  `.github/workflows/kernel-sketch.yml`.
- `src/kernel/spacePath.ts` has a Rust copy in `kernel/geom-solidcore/`, held to it by shared vectors. When it gives another
  answer, change its copy too, then rewrite the vectors with `WRITE_KERNEL_VECTORS=1 bunx vitest run tests/kernel-sweep-vectors.test.ts`.
- `src/kernel/generated/` is written from `kernel/api`: after a change there run `cargo run -p xtask -- types` in
  `kernel/` and commit both.
- CI (`.github/workflows/checks.yml`) runs `--all` as eleven jobs: ten shares of vitest
  (`scripts/test.sh --vitest --shard <i>/10`, `tests/shards.ts`) and the rest (`--no-vitest`), after two that get the sketch
  solver's file (`sketch-solver.yml`) and the kernel module (`kernel-module.yml`) for them. A failing share runs the same
  way locally. The longest test files (`LONGEST` in `tests/shards.ts`) and the kernel module's own checks
  (`tests/kernel-module/*.check.ts`) are divided over the shares by test, so a test in them builds on no other test of its file.
  What takes long goes to the shares by its time; when they come out uneven over several runs, `scripts/shard-times.ts`
  says how to measure the times again.
- Speed: `node --import tsx scripts/bench.ts` (editing, distances, opening, the pointer) and, on a build,
  `scripts/bench-startup.ts` (first paint to first solid). Compare only runs made side by side on one machine; a faster
  way must give the same answers (the golden sessions, and the old code beside the new one on recorded sketches).
- Conventions: vitest `describe`/`it`, assertions against upstream oracle values with explicit tolerances, ops called through `DesignOps` as an agent would; negative script fixtures in `scripts/tests/run.sh` assert an exit code and a stderr substring.
- A port unit lands with its test (porting guide §10); never commit a failing test.
- Recorded sessions (`tests/sessions/`, its README says how): a new or changed command lands with a session that uses it, and a bug shown by a sequence of steps with a session that replays it. A failing golden file names the first entry whose design moved: fix the code, or record again when the move is meant and say why in the commit.
- Kernel gate (`docs/kernel-gate-km0-measuring.md`): a new operation of the kernel gets its request and answer in `kernel/api`, its entry in
  `src/kernel/operations.ts` (what it promises, its refusals, what a mesh body answers), its rule in
  `tests/kernel-gate/families/` and its request in `tests/kernel-gate/every.ts`, or `bun run check` or
  `tests/kernel-api.test.ts` fails. The same pull request also writes the operation in Rust.
