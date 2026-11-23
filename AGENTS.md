# AGENTS.md

# Porting solidcraft

Start every port iteration with upstream's roadmap diff since the ledger pin (`ROADMAP.md` and
`docs/roadmap-detail.md`) for a first impression of what moved, then follow
`docs/solidcraft-porting-guide.md` §13.3–13.4.

For every port iteration of solidcraft to NuoCAD note the solidcraft git commit hash in the CHANGELOG.md
to mark what version was ported and what needs to be ported when a newer solidcraft version is pulled.

## Skill routing

When the user's request matches an available skill, invoke it via the Skill tool. Route only to skills in the session's available-skills list; answer directly for quick questions or small scoped edits.

Key routing rules:
- Product ideas/brainstorming → invoke /office-hours
- Strategy/scope → invoke /plan-ceo-review
- Architecture → invoke /autoplan
- Design system/plan review → invoke /design-consultation or /plan-design-review
- Full review pipeline → invoke /autoplan
- Bugs/errors → fix them directly: one read-only check of the cause, or a focused failing test first when the cause is unclear; then fix it and run that test
- QA/testing site behavior → invoke /qa or /qa-only
- Code review/diff check → invoke /review
- Visual polish → invoke /design-review
- Building UI → once it renders, invoke /design-review --build <preview url> (opt-in)
- Ship/deploy/PR → invoke /ship (merge + deploy: the user types /land-and-deploy)
- Save progress → invoke /context-save
- Resume context → invoke /context-restore
- Author a backlog-ready spec/issue → invoke /spec

## Testing

- `bun install --frozen-lockfile` once (network), then `scripts/test.sh --all`: type check, vitest, app build, doc checks, fixtures; no cargo, no network.
- Lanes: `bun run check` (tsc), `bun run test` (vitest, `tests/**/*.test.ts`), `scripts/test.sh --docs`, `scripts/test.sh --fixtures`.
- Conventions: vitest `describe`/`it`, assertions against upstream oracle values with explicit tolerances, ops called through `PilotCadOps` as an agent would; negative script fixtures in `scripts/tests/run.sh` assert an exit code and a stderr substring.
- A port unit lands with its test (porting guide §10); never commit a failing test.
- Recorded sessions (`tests/sessions/`, its README says how): a new or changed command lands with a session that uses it, and a bug shown by a sequence of steps with a session that replays it. A failing golden file names the first entry whose design moved: fix the code, or record again when the move is meant and say why in the commit.
