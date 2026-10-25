# AGENTS.md

# Porting solidcraft

Start every port iteration with upstream's `ROADMAP.md` diff since the ledger pin for a first impression
of what moved, then follow `docs/solidcraft-porting-guide.md` §13.3–13.4.

For every port iteration of solidcraft to NuoCAD note the solidcraft git commit hash in the CHANGELOG.md
to mark what version was ported and what needs to be ported when a newer solidcraft version is pulled.

## Skill routing

When the user's request matches an available skill, invoke it via the Skill tool. Route only to skills in the session's available-skills list; answer directly for quick questions or small scoped edits.

Key routing rules:
- Product ideas/brainstorming → invoke /office-hours
- Strategy/scope → invoke /plan-ceo-review
- Architecture → invoke /plan-eng-review
- Design system/plan review → invoke /design-consultation or /plan-design-review
- Full review pipeline → invoke /autoplan
- Bugs/errors → invoke /investigate
- QA/testing site behavior → invoke /qa or /qa-only
- Code review/diff check → invoke /review
- Visual polish → invoke /design-review
- Ship/deploy/PR → invoke /ship or /land-and-deploy
- Save progress → invoke /context-save
- Resume context → invoke /context-restore
- Author a backlog-ready spec/issue → invoke /spec

## Testing

- `bun install --frozen-lockfile` once (network), then `scripts/test.sh --all`: type check, vitest, app build, doc checks, fixtures; no cargo, no network.
- Lanes: `bun run check` (tsc), `bun run test` (vitest, `tests/**/*.test.ts`), `scripts/test.sh --docs`, `scripts/test.sh --fixtures`.
- Conventions: vitest `describe`/`it`, assertions against upstream oracle values with explicit tolerances, ops called through `PilotCadOps` as an agent would; negative script fixtures in `scripts/tests/run.sh` assert an exit code and a stderr substring.
- A port unit lands with its test (porting guide §10); never commit a failing test.
