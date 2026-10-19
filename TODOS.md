# TODOS

Deferred items with context. Format per gstack `review/TODOS-format.md`.

## DONE (moved into the plan) — Pilot-port one vertical slice under the porting guide

- **What:** `sketch.create` → `sketch.rectangle.two_point` → `sketch.finish` → `solid.extrude` → `solid.fillet` → `inspect.measure` over three oracle recipes, now step 3a of `docs/plans/2026-10-18-solidcraft-port-plan.md`.
- **Context:** Deferred by the 2026-10-18 CEO review; the owner accepted both voices' challenge at the 2026-10-19 gate (uc1b), so the pilot blocks the full contract instead of following it.

## P3 — File the solidcraft inconsistencies as upstream issues

- **What:** Open issues on `bherbruck/solidcraft` for: stale `screenshot` tool description ("CPU render" vs GPU, `crates/mcp/src/tools.rs:183`); `Remote::call` retry may double-apply `engine.execute` (`crates/mcp/src/backend.rs:186-188`); `execute`/`batch` params not schema-validated; skills' "no distance limit" edge-pick note now stale (`skills/solidcraft-modeling/SKILL.md:40`); README 75/76 vs oracle.md 83/83; `NOTICE:13` lists one vendored crate while six are vendored; README licence badge links a missing `LICENSE`; repository URL disagreement (`bherbruck/` vs `tangency-labs/`); `xtask i18n --add-missing` key form (`cmd.<dotted id>` vs underscores, unconfirmed); whitespace runs in tool descriptions (`crates/mcp/src/tools.rs:186,191,193`); the MCP layer never sends `control.pending`, so the 60 s timeout path is unreachable from MCP. Receipts: `docs/solidcraft-investigation.md` §16.
- **Why:** Good citizenship toward the project whose code NuoCAD takes; fixes flow back into the vocabulary NuoCAD ports.
- **Pros:** Cheap; builds a relationship with upstream.
- **Cons:** Outward-facing; the owner decides tone and timing.
- **Context:** Found in the 2026-10-18 investigation (`docs/solidcraft-investigation.md`, section "Inconsistencies").
- **Effort:** human S / CC S. **Priority:** P3. **Depends on:** owner approval.

## P3 — Attribution checker

- **What:** A script that fails when a file under `src/` or `spec/` carries a `// adapted from solidcraft` marker without a row in `ATTRIBUTION.md`, mirroring solidcraft's `cargo xtask assets`.
- **Why:** Keeps the MIT notice obligation mechanical once code is ported.
- **Pros:** Small; prevents silent licence drift.
- **Cons:** Nothing to check until the first ported file exists.
- **Context:** Deferred by the 2026-10-18 CEO review (P5: no abstraction before the problem exists). Add it with the pilot slice.
- **Effort:** human S / CC S. **Priority:** P3. **Depends on:** the pilot slice.

## P2 — Exposure-policy eval: typed tools vs execute+catalogue

- **What:** Once a runtime exists, run ten oracle recipes under two MCP exposure policies (one tool per method; `execute` + `list_commands` + a scriptable TS SDK) and record completion rate, tool-call count, silent-error rate, latency and model cost per task.
- **Why:** Both CEO voices (2026-10-18) said the exposure default should be chosen by task success, not by the D12 token count; large tool lists degrade selection.
- **Pros:** Turns a taste decision into a measured one; the first skills are written against the winning policy.
- **Cons:** Needs the pilot slice and an MCP server; costs model tokens.
- **Context:** Plan §7 and §10 (hybrid recommended provisionally); D12 records the token floor. Clients to compare: Claude Code and Codex.
- **Effort:** human M / CC S. **Priority:** P2. **Depends on:** pilot slice, MCP server.
