# NuoCAD

A repository of components that AI agents use for CAD workflows: a TypeScript CAD interface whose
commands are defined once, in a command registry, and reached by agents through a few generic MCP
tools that take a command id, an append-only design log with the author's intent on every step,
and a library of engineering knowledge. Today it holds the design doc, the porting guide
under which solidcraft's basic CAD vocabulary is ported, repeatedly, as upstream moves, and the
browser CAD app (`src/ui`, its UI ported from solidcraft's) over the CAD runtime (`src/runtime`).

Start with `docs/solidcraft-porting-guide.md` §0 (the first ten minutes), then `docs/cad-api.md`
(the interface and its MCP mapping), then `docs/solidcraft-port-ledger.md` (what is ported and
at which upstream commit). The investigation behind them is `docs/solidcraft-investigation.md`;
the product design is `docs/design.md`.

```sh
bun install --frozen-lockfile   # pinned tsc, ajv, tsx, vite, React, fflate and the Anthropic SDK
bun run dev                     # the CAD app at http://localhost:5173 (UI ported from solidcraft's ui-egui)
bun run build:lib               # the npm package `nuocad` an embedding app installs, with its MCP tools and the `nuocad-mcp` server, into dist/lib and dist/types (docs/library.md)
bun run check                   # tsc over src/, spec/, tests/ and scripts/
bun run test                    # vitest: the pilot slice and the sketch tools against upstream's oracle cases, plus hostile-params, params-schema, edge-case, replay, kernel, solver, runtime and UI tests, and the recorded sessions (`tests/sessions/README.md`)
scripts/test.sh                 # every lane: tsc, vitest, the app build, doc checks, negative fixtures (no cargo, no network)
```

Supported tool versions: bash ≥ 3.2 (macOS's works; no `mapfile`, no associative arrays),
git ≥ 2.40, jq ≥ 1.7, bun ≥ 1.3, python3 ≥ 3.11 (for the doc checks and `scripts/lib/*.py`).
cargo and rustup are needed only by `scripts/solidcraft-extract.sh` and the sync script's
upstream build, which read the pinned revision's `rust-version` and name the `rustup` command to
run when yours is older. TypeScript 7.0.2 comes from `bun.lock`.

Licence: MIT (`LICENSE`); upstream notices in `NOTICE`; adapted files in `ATTRIBUTION.md`.
