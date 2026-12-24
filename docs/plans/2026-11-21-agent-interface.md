# Plan: the agent interface (MCP), derived from one command registry

Written 2026-11-21 from the code at `f1277c0`, solidcraft pin `578451de`. Status: **draft for the
owner's review**. Stage 1 is specified to build; every later stage is outlined here and gets its own
spec before it starts. Decided so far (owner, 2026-11-21, see "Decisions"): a command's single
definition lives in source, the schema builder is NuoCAD's own code, and the MCP server exposes a
few generic tools. Nothing below depends on whether NuoCAD is open-sourced.

The subject is what an AI agent needs to build designs through NuoCAD, for 2D sketches and 3D
solids alike, and how to get it without writing agent code per feature: one definition per command,
and everything an agent touches derived from it.

## Summary

- NuoCAD has no MCP server yet. It has the contract (`docs/cad-api.md` §6) and the op layer the
  server will expose (`src/ops`). The op layer was driven the way an agent would drive it; the
  findings are in "What the probes found".
- The largest gap is sight. An agent can change a sketch and cannot read it, and an edit that
  wrecks the shape answers `ok`.
- A command is declared by hand in ten places today. An MCP layer on top would be an eleventh.
  The plan replaces them with one definition per command in `src/ops/commands/`, from which
  validation, types, dispatch, the runtime protocol, the catalogue overlay and the MCP tools are
  derived.
- Behaviour every command should share (dry run, postconditions, the change report, notices,
  failure diagnosis, compact replies) is built once, in the pipeline every call passes through.
  A feature added later gets all of it by being defined.
- Reads, change reports, selectors, postconditions and notices all work on the same entity tables
  (points, curves, constraints and profiles of a sketch; faces, edges and bodies of a design), so
  what is built for sketches serves solids.
- The MCP server exposes about a dozen generic tools (`read`, `execute`, `batch`, describe, list
  and the tools about the document), not a tool per command. A command's schema is read on demand,
  so the tool list does not grow when a feature is added.
- Six stages. Stage 1 (reads and change reports, with the registry seeded by four reads) needs no
  MCP server and is specified in full below.

## What the probes found

Run 2026-11-21 against `PilotCadOps` at `f1277c0` (`execute`, `getState`, `sketches`). Each row
becomes a test in Stage 1 or a later stage.

| # | What was done | What came back | What the agent was not told |
|---|---|---|---|
| 1 | L outline as one `sketch.line` (six points, `closed`, no `infer`), then `sketch.dimension` of `l4` to 99 | `status: ok`, `dof 9` | `l3.end` moved from (10, 10) to (10, −33.26); the one 900 mm² profile became three regions that cross each other |
| 2 | A refusal's `recovery` says "get_state lists the sketch's entities" (`src/ops/errors.ts:137`) | `getState()` has steps, bodies and conflicts | No points, coordinates or constraints: only the UI's `sketches()` view holds them (`src/ops/cadops.ts:716`) |
| 3 | A conflicting dimension on a fully constrained outline | "it conflicts with k2, k4, k6, k8, k10" | What `k2` is: no read lists constraints |
| 4 | A second circle on the centre of the first | `created.constraints: ["k13"]` | That `k13` ties the two centres (drawn `connect: true` by default) |
| 5 | The same outline with exact axis-aligned coordinates, `infer` left off | `dof 10` | `infer: true` gives `dof 4`: the coordinates carried no intent |
| 6 | `solid.fillet` of radius 30 on a 5 mm plate | A committed failed step: `StdFail_NotDone: BRep_API: command not done` | Which edge failed, and what radius fits |
| 7 | `solid.fillet` with `{all: "B"}`, `B` a body name | `UnresolvedReference`, fix "the step exposes no entities" | That `B` is a body and which step built it |
| 8 | `solid.fillet` with one wrong role on a 33-edge body | The 33 candidate roles, in `fix` and again in `context.candidates` | Nothing; it is told twice |
| 9 | `solid.extrude` of a sketch with a circle crossing the outline | Roles such as `side:l1#3`, `bottom#4`, `edge:12` | Which face is where: centres and normals are in `getState()` only, with 17-digit numbers |
| 10 | An L bracket with one hole, dimensioned | 13 calls, each with `intent`, `expected_revision` and a fresh `operationId` | Nothing; it is 13 round trips |

Measured on the same machine (36 rectangles, 145 points): a `sketch.dimension` edit takes 19 ms;
`determined()` (one solver probe per point, `src/sketch/planegcs.ts:84`) 193 ms; a probe per
coordinate (pin x, then y) 368 ms. With 37 points the probes take 11 and 15 ms.

## Where a command is declared today

Verified at `f1277c0`. Adding `solid.revolve` today means touching every row.

| # | Place | File | Holds |
|---|---|---|---|
| 1 | Key lists | `src/ops/cadops.ts:303`, `src/ops/sketchops.ts:106` | Which params a command accepts |
| 2 | Param types | `src/ops/cadops.ts:127` (`SketchEditParams`) | The TypeScript shape of the params |
| 3 | The `CadOps` interface | `src/ops/cadops.ts:228` | One typed method per command |
| 4 | Dispatch | `src/ops/cadops.ts:566` (`execute`) | A switch from id to method; reads are refused here |
| 5 | Validation | `src/ops/cadops.ts:1280` (`paramsError`), `:1401` (`loadedParamsError`) | Types, ranges and rules, by hand |
| 6 | Replay | `src/ops/replay.ts:194` (`producersOf`), `:219` (`runStep`) | What a step depends on and how it builds |
| 7 | Runtime protocol | `src/runtime/protocol.ts:16` (`OpCall`), `src/runtime/runtime.ts:174` | The message the UI sends, and its dispatch |
| 8 | Replay growth | `src/runtime/runtime.ts:253` (`growCall`) | Which param a replay animates |
| 9 | Catalogue overlay | `docs/cad-catalogue.overlay.json` | JSON Schema of params and result (8 of 183 authored), effects, variants |
| 10 | Contract prose | `docs/cad-api.md` §9 | What each command settled |

Rows 1, 2, 5 and 9 say the same thing four times and can disagree. Row 9 is the only one an MCP
tool list could be generated from, and it covers 8 commands of the 50 implemented.

## What upstream already has

solidcraft ships an MCP server (`crates/mcp`). Read at `578451de`. Where upstream has the command or
the field, NuoCAD takes its name (porting guide §4, rules 4 and 5).

| Need | Upstream | NuoCAD today | Stage |
|---|---|---|---|
| Read a sketch | `sketch.inspect` (points, curves, constraints, profiles, per-entity `fully_constrained`), about 5 KB | Not ported (ledger: `not_started`) | 1 |
| Solver status in under 100 bytes | `sketch.solve` | Not ported | 1 |
| Which coordinates are still free | No | No | 1 |
| Loose ends of a sketch | No | `src/sketch/ends.ts`, UI only | 1 |
| What an edit moved | No (only `sketch.move_points` reports `moved`) | No | 1 |
| Faces and edges with geometry | `model.faces`, `model.edges` (area, centroid, normal, cylinder; length, ends) | Roles, centres and normals in `getState()` | 3 |
| Pick by predicate ("faces whose normal is +z") | No (`select.sharp_edges`, `faces: "cylinders"` only) | `{all: <step>}` on fillet | 5 |
| Postconditions on a call | `expect` on `execute` and `batch`: volume, body count, bounding box; checked after the call landed | No | 2 |
| Dry run | On three commands | `PilotCadOps.preview()`, UI only | 2 |
| Describe a command with schemas | `engine.describe`, `engine.commands` | `listCommands()`, no schemas | 4 |
| Infer constraints from coordinates | `sketch.auto_constrain`: returns ids, no dry run | Not ported | 5 |
| Agent-chosen ids | `ids` on `sketch.line` | No | 5 |
| Batch with one boundary | `batch` | Specified (`docs/cad-api.md` §5), not built; the `$<n>` references of `src/runtime/record.ts` are most of it | 5 |
| Why a fillet failed | No | No | 3 |
| Renders with entity labels | `screenshot`, no labels | No | 6 |

Upstream's skills record what its agents get wrong, and the plan takes each as a requirement:
"`ok: true` alone proves nothing" (a cut that leaves the volume unchanged has missed); every sketch
should end at 0 degrees of freedom; a failed feature is edited, never rebuilt; a sketch above 0
degrees of freedom can change shape after a parameter change.

## Architecture

### Principles

1. **One definition per command, in source, beside its implementation.** A file in
   `src/ops/commands/` holds the id, the params schema, the result schema, the effects, the
   precondition and the functions that run it. Nothing else declares the command.
2. **Params have meaning, not only type.** A param is a length, an angle, a point, a reference to a
   step, a body, a sketch entity, a face or an edge. From the meaning the pipeline derives range
   checks, reference resolution, the candidates an error lists, a step's dependencies and where a
   selector may stand in.
3. **Shared behaviour is built once, in the pipeline.** `mutate()` (`src/ops/cadops.ts:785`) is
   already the one path every mutation takes. Dry run, postconditions, the change report, notices
   and diagnosis go there.
4. **Results are values with a schema; text is rendered by one renderer.** No command formats its
   own reply for an agent.
5. **One set of entity tables for sketches and solids.** Reads return rows, change reports are
   diffs of rows, selectors filter rows, postconditions assert on rows, notices are rules over
   diffs.
6. **A selection is a reference** (porting guide §4, rule 10). A selector is resolved when the step
   lands and recorded as what it named (`docs/cad-api.md` §4), so replay never evaluates it again.
7. **Upstream's names first.** A NuoCAD addition is an extra field or an extra param, never a
   renamed one.
8. **Machine time is cheap, round trips are not.** Where the runtime can find out more by trying
   (which edge fails, what radius fits, which coordinate is free), it does, within a stated budget.

### The command definition

```ts
// src/ops/registry.ts
export interface CommandDef<P = unknown, R = unknown> {
  /** Upstream's id grammar (porting guide §4, rule 1). */
  readonly id: string;
  readonly effects: "read-only" | "mutating" | "file-io" | "external";
  /** One sentence: the first line of the tool description and of describe. */
  readonly summary: string;
  readonly params: ObjectSchema<P>;
  readonly result: Schema<R>;
  /** What the port covers and refuses (the overlay's supportedVariants and rejectedModes). */
  readonly supported?: readonly string[];
  readonly rejected?: readonly string[];
  /** A rule across fields that the schema cannot say; the refusal names a pointer. */
  readonly check?: (params: P) => ErrorBase | null;
  /** A read: answers from the document, appends nothing. Stage 1. */
  readonly read?: (params: P, doc: ReadContext) => Result<R>;
  /** Stage 1 only, for the reads that keep the checks they had before the registry (inspect.measure,
   *  sketch.export_dxf, and #23's sketch.inspect and sketch.solve): the pipeline skips schema
   *  validation and reference resolution, and the `PilotCadOps` handler of that name answers with
   *  the checks it always had. Stage 2 removes it. */
  readonly ownChecks?: "measureRead" | "exportDxfRead" | "inspectRead" | "solveRead";
  /** A mutation. Stage 2 specifies these four; they replace rows 4 to 8 of the table above. */
  readonly available?: (doc: ReadContext) => ErrorBase | null; // Disabled, naming satisfiedBy
  readonly decide?: unknown;   // what the step records when it lands
  readonly build?: unknown;    // how the step builds on replay
  readonly diagnose?: unknown; // what to try when it fails, within a budget (stage 3)
}
```

A step's dependencies (`producersOf` today) are not a function of the definition: they are the
params whose schema is a reference to a step, a sketch or an entity.

This registry and the step registry of `2026-11-18-extensions-mesh-assemblies.md` (its step E2) are
one registry. An extension step is a `CommandDef` whose `build` is the extension's builder (the
builder contract, E3); an extension may also register reads and `external` commands, which the
host runs (`2026-11-22-mcp-library.md`, "What an embedding app needs").

### Param meanings

Built with a small builder in `src/ops/schema.ts` (no new dependency), each emitting JSON Schema
2020-12 with an `x-kind` annotation.

| Builder | Accepts | Checks | Derived from it |
|---|---|---|---|
| `length()` | mm | finite, 0.000001 to 1,000,000 | units in docs, rounding |
| `coordinate()`, `point2()`, `point3()` | mm | finite, within ±1,000,000 | the same |
| `angle()` | degrees | finite | the same |
| `count(min, max)` | whole number | range | |
| `text(max)`, `flag()`, `oneOf(...)` | | length, enum | |
| `sketchRef()` | a sketch's step id or name; default the open sketch | on the path | dependency; candidates in the refusal |
| `bodyRef()` | a body's name | exists | candidates |
| `stepRef()` | a step id, or the name of the sketch or body it made | on the path | dependency; candidates |
| `sketchEntity(kinds)` | a point, curve or constraint id of the sketch | exists, of that kind | candidates; from stage 5 a selector |
| `entityRefs("face" \| "edge")` | `[{step, role \| index}]` or `{all: step}` | resolves | dependency; candidates; the recorded decision; from stage 5 a selector |
| `profilePicks()` | `"all"`, indexes, `{curves}`, `{point}` | as `selectProfiles` | the recorded decision; from stage 5 `{inside, outside}` |
| `newIds(prefix)` | ids the agent chooses for what the command creates | unused, well formed | stage 5 |

### The pipeline

| Step | Today | Stage |
|---|---|---|
| Meta: `intent`, `expected_revision`, `operationId` | `mutate()` | kept |
| Idempotent retry, stale revision | `mutate()` | kept |
| Schema validation | by hand per command | 1 for reads, 2 for all |
| Reference resolution, candidates in refusals | by hand per command | 1 for reads, 2 for all |
| Precondition (`Disabled`) | by hand per command | 2 |
| Rules across fields | by hand per command | 2 |
| Trial on a copy of the log | `trial()`, sketch edits only | 2: every mutation |
| Dry run: answer the trial, append nothing | `preview()`, UI only | 2 |
| Postconditions (`expect`): refuse when the trial does not meet them | no | 2 |
| Append | `appendEntry()` | kept |
| Change report: a diff of the document before and after | no | 1 |
| Notices: rules over the diff | no | 1, more in 3 |
| Diagnosis of a failed step | no | 3 |
| Compact rendering | no | 4 |

NuoCAD's `expect` refuses before anything lands, where upstream's reports after the fact: the trial
already exists, so a postcondition that fails costs no entry in the log.

### Entity tables

| Scope | Table | Row key | Columns |
|---|---|---|---|
| Sketch | points | id | `at`, `world`, `fixed`, `fully_constrained`, `free` |
| Sketch | curves | id | `type`, its points and their `*_at`, `radius`, `construction`, `fixed`, `fully_constrained`, `free` |
| Sketch | constraints | id | `name`, `type`, the entities it ties, `value`, `driven`, `redundant` |
| Sketch | profiles | index | `area_mm2`, `centroid_sketch`, `curves`, `holes`, `material`, `pick` |
| Body | faces | step and role | `index`, `type`, `area`, `centroid`, `plane_normal`, `cylinder`, `point` |
| Body | edges | step and role | `index`, `type`, `length`, `mid`, `start`, `end`, the two faces, `convex` |
| Design | bodies | name | `step`, `volume_mm3`, `area_mm2`, `bbox`, `center_of_mass`, face and edge counts |
| Design | steps | step id | `command`, `intent`, `status`, `error`, the name it gave |

The sketch tables are stage 1. The face and edge columns beyond role, centre and normal need the
kernel seam to say more (stage 3).

### What is derived

| Surface | From the registry | Stage |
|---|---|---|
| Param validation and refusals | schema | 1 for reads, 2 |
| `read(id, params)` and `execute(id, params, meta)` | lookup | 1, 2 |
| Typed `CadOps` methods and param types | inferred from the schemas | 2 |
| The runtime's `Request` for reads and mutations | generic `{id, params}` | 1, 2 |
| The catalogue overlay's `paramsSchema`, `resultSchema`, `effects`, variants | `scripts/gen-catalogue.ts` reads the registry | 1 |
| The recorded-session coverage gate (`tests/sessions.test.ts`) | ids and effects | 2 |
| Which generic MCP tool takes a command | its effect class | 4 |
| `describe_command`, `list_commands`, the ids in `execute`'s description, the schema a refusal carries | the definitions, asked of the runtime through the `commands` and `describe` messages, so commands registered in another process count | 4 |
| `engine.describe`, `engine.commands` | the same data | 4 |
| An example call per command | from `tests/sessions/*.calls.json`, which the coverage gate keeps complete | 4 |
| Skill text checked against real commands (porting guide §12) | ids | 4 |

## Stages

```
1 Reads and change reports ──┬─► 2 Every command in the registry ──┬─► 4 MCP adapter ──► 5 Agent-shaped authoring
   (registry seeded)         │      (dry run, expect, names)       │      (and the eval baseline)
                             └─► 3 Sight and diagnosis for solids ─┘                       └─► 6 Vision and shared pointing
```

Stage 3 uses only the read path of stage 1, so it can run beside stage 2. Stage 4 is the first
that needs an owner decision on timing (open decision 1). Built so far: stage 1 (#29, 2026-11-21) and stage 4's
adapter as a library, ahead of stage 2 (#41, 2026-11-23; `2026-11-22-mcp-library.md`, "Built so far"), whose
tools reach the runtime through its protocol only, so stage 2 enriches them without changing them. The descriptions did
not wait for stage 2 (2026-12-23): `scripts/gen-catalogue.ts` writes the overlay's sentence, schemas and variants of every
command implemented by hand to `src/runtime/generated/command-docs.json`, which `describe_command` and `list_commands`
answer from, and `tests/command-docs.test.ts` and `tests/command-docs-recorded.test.ts` hold them to the code. What stage
2 still brings these commands: one definition that checks the call and describes it, the schema in every refusal, a dry
run and `expect`.

| Stage | What it adds | Depends on | Effort (human / CC) |
|---|---|---|---|
| 1 Reads and change reports | The schema builder, the registry with four reads, `sketch.inspect`, `sketch.solve`, `changed` and `notices` on every mutation result, refusals that explain | nothing | ~6 days / ~4 h |
| 2 Every command in the registry | The 50 implemented commands move to definitions; rows 1 to 8 of "Where a command is declared today" go; dry run and `expect` for every mutation; a step named by the name of its sketch or body; unknown ids answered with candidates everywhere | 1 | ~2 weeks / ~1.5 days |
| 3 Sight and diagnosis for solids | `model.faces`, `model.edges` (upstream's fields, plus `type`, the two faces of an edge, `convex`); face and edge roles added and removed in `changed`; notices for a body whose volume an entry did not change; `diagnose` for `solid.fillet` (which edges fail, the largest radius that builds) and for an extrude without profiles (the loose ends) | 1 | ~1.5 weeks / ~1 day |
| 4 MCP adapter | About a dozen generic tools: one per effect class (`read`, `execute`, and one each for file and external commands), `batch`, and the tools about the document; `describe_command` and `list_commands` answered from the registry; `get_state`, `get_history`, `get_operation` as registry reads; the voice notes recorded with the design, with the step each belongs to and its transcript ("Voice notes" below); a `BadParams` refusal that carries the command's param schema; the compact renderer; a stdio server over a headless runtime; skills checked against the registry; the eval baseline | 2 | ~1.5 weeks / ~1 day, plus ~3 days / ~3 h for voice notes and their transcripts |
| 5 Agent-shaped authoring | `batch` with `$<n>` references (one resolver with `src/runtime/record.ts`); agent-chosen ids; selectors wherever entities are named; `{inside, outside}` profile picks; `sketch.auto_constrain` with the dry run stage 2 gives it; a whole sketch in one call | 4 | ~3 weeks / ~2 days |
| 6 Vision and shared pointing | A render with entity ids drawn on it; reading the user's selection and highlighting entities, when a UI is attached. Specified in `2026-12-18-agent-views.md` (with the relay into the open tab and the MCP debug window) | 4, and a UI for the second half | see that plan |

**The eval.** From stage 4 on, a fixed set of modelling tasks is run by an agent and scored against
values the tests already hold (the oracle cases of `tests/sketch.test.ts` and `tests/pilot.test.ts`):
measures within tolerance, degrees of freedom at finish, round trips, tokens. It is run again after
each later stage, so a change to the tool set or to the shape of a reply is judged by a number. It
is a paid run and gets a preregistered plan of its own first.

**Stage 4 in more detail**, because it is what "MCP support" names. The server exposes a few
generic tools, not a tool per command (owner, 2026-11-21); this replaces gate decision d1a of
`docs/cad-api.md` §6.

- **One tool per effect class, plus the tools about the document.** `read` takes every `read-only`
  command and `execute` every `mutating` one, each as `{id, params}` (with `intent`,
  `expected_revision` and `operationId` for a mutation). `file-io` and `external` commands get a
  tool each. A command sent to the wrong tool is refused with the name of the tool that takes it.
  The annotations then still tell an auto-approving client the truth (`docs/cad-api.md` §6):
  `readOnlyHint` on `read`, `destructiveHint` on the file tool, `openWorldHint` on the external
  one. Beside them: `batch`, `list_commands`, `describe_command`, `amend`, `retract`, `resolve`,
  `get_state`, `get_history`, `get_operation`. The tool definitions do not grow when a command is
  added. The stage's own spec fixes the names.
- **Schemas travel on demand, since they are not in the tool list.** `describe_command` answers one
  command's summary, param and result schemas, variants and an example call. `list_commands` takes
  a filter and answers ids with a one-line signature each (upstream's lesson: an agent must never
  list all commands unfiltered). The description of `execute` carries the command ids alone. A
  `BadParams` refusal carries the command's param schema (`BadParamsError.context.schema` in
  `spec/cad-api.ts` is there for it), so one wrong call teaches the shape.
- Results as `structuredContent` (the JSON) and one text block from the compact renderer: fields
  that are empty or at their default dropped, numbers rounded by unit (lengths to 0.000001 mm,
  values under 1e-9 to 0), lists of like rows as tables, long lists cut with a count.
- The adapter attaches to a runtime through the messages of `src/runtime/protocol.ts`, so the same
  adapter serves a headless runtime (tests, the eval), the open browser tab or Electron window
  (`docs/design.md`, "Local MCP in browser and Electron") and a runtime on a server
  (`2026-11-21-remote-runtime-findings.md`).
- The adapter is a library as well as a server (owner, 2026-11-22): `nuocad/mcp` holds the tools as
  values a host picks from, changes and extends, `nuocad/mcp/server` binds a tool list to the
  official MCP SDK (an optional peer dependency), and the stdio server is their default assembly.
  The design and its decisions: `2026-11-22-mcp-library.md`.
- What an embedding app sets (proposed 2026-11-22 from Wingwright Studio's requirements;
  `2026-11-22-mcp-library.md`, "What an embedding app needs"): `createServer` takes the
  server's name and version, its instructions, the host's own resources and prompts, and the
  tools; the transport is stdio or Streamable HTTP (a handler the host mounts, in Electron's main
  process for Studio); the runtime is in process or a `RuntimeClient` over a `Transport`, and a
  worker's runtime serves further clients over a `MessagePort`. `nuocad-mcp` is the first user.
- Commands the adapter does not run: an `external` command goes to a handler the host passes when
  it builds the tools. The handler reads the document through the runtime and answers with the
  revision it read; it changes the design only through `execute`.
- Commands asked of the runtime, not imported: `list_commands`, `describe_command`, the ids in the
  tool descriptions and the check of an external command's params come from new messages of
  `src/runtime/protocol.ts` (`commands`, `describe`, `check`), so commands an extension registered
  in a worker reach a server in another process. A registration after the server started pushes a
  counter, and the server sends `notifications/tools/list_changed`.
- Acceptance for hosts: an embedding app builds its server with `createServer` and adds an
  extension's read and external command, which a client reaches through `read` and the external
  tool (the test: `2026-11-22-mcp-library.md`, "Testing").
- Resources for the design and the catalogue, with an update notice when another writer (the person
  at the UI) moves the revision.
- What the generic tools make obsolete goes in this stage: the overlay's `toolName` and the tool
  column of `docs/generated/cad-tools.md`, the `mcp-profiles.json` of `docs/cad-api.md` §6 (never
  built), and the per-command count of `scripts/count-tool-tokens.ts`, which then measures the
  generic tools and the server's instructions. `docs/cad-api.md` §1, §6 and §8 and the porting
  guide §4 rule 3 and §12 are rewritten to match.

**Stage 5, the whole sketch in one call.** The agent sends geometry, constraints and dimensions
together, for instance as SVG path data (`M0,0 H60 V10 H10 V40 H0 Z` says horizontal, vertical,
closed and the lengths). It is built as an expander: one call becomes a batch of ordinary upstream
commands, so the log holds only the ported vocabulary (open decision 2).

**Voice notes** (owner, 2026-11-21: the MCP support includes them). A design can carry spoken
notes recorded while it was built, or narration added over its replay (`src/project/audio.ts`,
`docs/plans/2026-11-18-construction-replay.md`, "Voice notes"). They say why a step was made,
which the log's `intent` says only in a line, so an agent that reads how a design was built, to
change it, explain it or continue it, should hear them too. They are part of stage 4; the
transcripts can be built earlier, since the UI can use them as well (the replay plan's "captions
from speech").

- **What a note is to an agent.** A row in a new table, beside the steps:

  | Scope | Table | Row key | Columns |
  |---|---|---|---|
  | Design | notes | id | `rev`, `after` (the history entry that made revision `rev`: its index, `stepId`, `command`, `intent`; null for a note at revision 0), `at`, `duration_ms`, `mime`, `transcript` (text, or null with `transcript_status`: `pending`, `failed`, `none`) |

  A note at revision `r` follows entry `r - 1`, the rule the replay plays it by. Notes are a
  NuoCAD addition (upstream has none), so the ids are NuoCAD's own: `notes.list` (the rows, with
  a filter by entry or revision range) and `notes.get` (one note; with `audio: true` its bytes as
  well). Both are `read-only` registry reads, so they arrive through `read` like any other.
- **Notes with the history.** `get_history` gives each entry the ids of the notes that follow
  it, so an agent reading the history sees which steps were talked about without a second call.
  The steps' own rows are unchanged.
- **The audio itself.** `notes.get` with `audio: true` answers an MCP `audio` content block
  (base64 and its MIME type), and each note is also a resource (`nuocad://design/notes/<id>`).
  Most models cannot hear audio, so the transcript is what makes a note useful to an agent; the
  audio is there for a client that can.
- **Transcripts** are made once and saved in the project, not made again on every read, in a
  file of their own: `transcripts.jsonl`, a header line, then one line per transcript
  (`{clip, asset, text, lang, by, at}`). `audio.jsonl` keeps schema 1. Both alternatives break
  older apps: a new field on a clip's line is dropped when an older app rewrites the index (it
  writes back the fields it knows), and a schema 2 index makes an older app play no note at all
  (`readIndex` reads a newer schema as unreadable). A project keeps files it does not know
  (`src/project/container.ts`), so an older app plays every note and leaves the transcripts
  alone. A transcript names its clip's asset as well as its id, so one whose clip was deleted or
  replaced is skipped with a warning. Who makes them is open decision 5. The CLI
  `bun scripts/project.ts audio` gains `--transcript <text>` so a script can set one.
- **Where the runtime gets them.** The runtime holds the log only (`open` carries `log`); the
  notes live in the UI's `DocFile.project` (`src/ui/store.ts`). The audio index (without the
  bytes) reaches the runtime with `open` and with a `notes.set` message whenever the UI adds,
  deletes or transcribes a note, and `ReadContext` gains `notes`. Bytes travel on request only.
  A headless runtime (tests, the eval) reads the index from the `.nuocad` file it opens.
- **Another writer.** A note does not move the revision (it is never a log entry), so the
  update notice that tells an agent the person at the UI changed the design also fires when a
  note is added or transcribed, with the note's id.
- **Out of this stage.** Notes written by an agent (text spoken through `addAudio`, or a text
  note without audio, which `audio.jsonl` cannot hold today): a change to the project file
  that appends nothing to the log, so it gets the `file-io` tool when it comes, not `execute`.
  Speech that builds the model (the replay plan's last section) uses the same transcripts and
  stays its own plan.

## Stage 1: reads and change reports

### Context

An agent building through NuoCAD's op layer works blind: it cannot read a sketch, and it is not
told what an edit did (probes 1 to 4). Tests and the UI can use the same data: the UI already
computes most of it for display. Nothing later in this plan works until an agent can see, and this
stage needs no MCP server. It also seeds the registry with the four reads, so the pattern every
later stage uses is proven on the smallest set.

### Out of scope

- The MCP server, tools, the compact renderer and rounding of numbers (stage 4).
- Moving any mutating command into the registry; candidates for an unknown sketch entity in a
  mutation's refusal (stage 2, where they follow from `sketchEntity`).
- Dry run and `expect` (stage 2).
- `model.faces`, `model.edges`, fillet diagnosis (stage 3).
- Refusing an edit because of what it changed: stage 1 reports, the agent decides.
- Removing the runtime's `measure` request (stage 2).

### 1a. The schema builder, the registry and the read path

New files:

- `src/ops/schema.ts`: the builders of "Param meanings" needed by four reads (`text`, `flag`,
  `oneOf`, `count`, `length`, `sketchRef`, `bodyRef`, objects, arrays, tuples, unions), with
  - `Infer<S>`: the TypeScript type of a schema;
  - `validate(id, schema, value): ErrorBase | null`: the first failure as `BadParams` with the JSON
    pointer, `expected` and `got` (`badParams` of `src/ops/errors.ts`); an unknown key is
    `BadParams` at `/<key>` with the keys the command takes, as `shapeError` words it today;
  - `toJsonSchema(schema): object`: JSON Schema 2020-12, `additionalProperties: false` on objects.
- `src/ops/registry.ts`: `CommandDef`, `defineCommand`, `ReadContext`, and `REGISTRY`, a map by id
  built from `src/ops/commands/index.ts`.
- `src/ops/views.ts`: `sketchesOf` and `profileViewParts` with the `profileViews` cache, moved
  unchanged out of `src/ops/cadops.ts` (private to that module today, `:1757` to `:1787`), so a
  read can build a `SketchView` without importing `cadops.ts` at run time. `SketchView` and
  `ProfileView` stay where they are and are imported with `import type`.
- `src/ops/commands/index.ts`: an explicit list of the definitions (no directory scan, so a bundler
  sees them).
- `src/ops/commands/sketch.inspect.ts`, `sketch.solve.ts`, `inspect.measure.ts`,
  `sketch.export_dxf.ts`: one definition each.

`ReadContext` is what a read may see, and no more: the replay state (steps, sketches, bodies), the
folded steps of the path (each step's params, intent and name: a sketch's name is a param of its
`sketch.create`), the log's `revision` and `head`, and the replayer's caches (`profiles`,
`determined`, `freedoms`, `measure`).

Importing `src/ops/commands/index.ts` loads no WASM and touches no DOM: `scripts/gen-catalogue.ts`
imports it.

Changes:

- `PilotCadOps.read(id: string, params: unknown): Result<unknown>`: looks the id up in the
  registry. An id that is in neither the registry nor `COMMAND_IDS` is `UnknownCommand` with the
  nearest id; an id in `COMMAND_IDS` whose definition is missing or has no `read` function (every
  mutating command, in stage 1) is `BadParams` at `/id`, expected "a read-only command". Then it
  validates, resolves references and calls `read`.
- `ops.inspect.measure` (`src/ops/cadops.ts:552`) and `ops.sketch.exportDxf` (`:453`) call `read`.
  Their results, error codes and error texts do not change, and several of their refusals differ
  from what the builders give: an unknown body is `BadParams` at `/body` listing the bodies; an
  unknown sketch is `BadParams` at `/sketch`; `sketch.export_dxf` treats a `null` param as absent,
  reads `units` in any case and answers `Disabled` from its gate before it looks the sketch up. So
  these two definitions set `ownChecks` to the name of their handler in `PilotCadOps`
  (`measureRead`, `exportDxfRead`): `read` skips `validate` and reference resolution for
  them, and their code stays in `PilotCadOps` (`paramsError`, `exportDxfOptions`,
  `exportGateError`, `sketchByKey` and the body lookup are private to `cadops.ts`, and a command
  file importing it would be a cycle). Their definition files hold the id, summary, schemas,
  effects and variants and no `read` function; `PilotCadOps` supplies `read` for the two ids as a
  closure over the code it has. Their schemas describe the same params for the overlay, and
  `sketch.export_dxf`'s leaves `path` out (it is in `rejected`). Stage 2 removes `ownChecks` when
  it unifies refusals, as a recorded contract break.
- New typed methods `ops.sketch.inspect` and `ops.sketch.solve`. Both ids join `listCommands()`,
  after the ids it lists today, with `method` and `toolName` formed as for the others. They do not
  join `KEYS` (their params are checked by their schema) nor `COMMAND_IDS` (a log may not name a
  read), so `NOT_LOGGED` in `tests/sessions.test.ts` needs no edit.
- `execute()` on a registry read answers `BadParams` at `/` with "a read: call read(id, params);
  it takes no meta" (for the two existing reads it names the typed method today,
  `src/ops/cadops.ts:581`).
- `sketch.export_dxf` is defined `read-only`: NuoCAD's returns the DXF text and writes no file
  (`path` stays in its `rejected` list). The overlay says `file-io` today, from upstream's command,
  which can write one; the generated entry says `read-only`.
- `src/runtime/protocol.ts`: a request `{kind: "read", id, params}` and a response
  `{kind: "read", ok: true, value}` or `{kind: "read", ok: false, error}`; `CadRuntime` answers it
  with `ops.read`. During a replay it answers for the prefix shown, as `measure` does.
- `scripts/gen-catalogue.ts`: for an id in the registry, the overlay's `paramsSchema` and
  `resultSchema` are `toJsonSchema` of the definition, `effects`, `supportedVariants` and
  `rejectedModes` come from it, and the entry carries `"registry": true` and `"authored": false`.
  The registry wins over a schema written by hand earlier (the generator keeps such a schema while
  `authored` is true, `scripts/gen-catalogue.ts:96`). `--check` fails when the overlay differs. The
  hand-written schemas of `inspect.measure` and `sketch.export_dxf` are replaced by the generated
  ones.

Reference resolution for `sketchRef()`: what `PilotCadOps.sketchByKey` resolves today (the step id
of a `sketch.create` on the path, or a sketch's name, case matched exactly, as `sketch.edit` and
`sketch.export_dxf` do); absent means the open sketch. No match, or absent with no sketch open, is
`UnresolvedReference` (`unresolvedReference(ref, step, candidates, "sketches")`): `ref` and `step`
are the param as given, or `null` and `""` when it is absent; `candidates` is one string per sketch
on the path, in path order, its name when it has one and else its step id. The open item "Sketch names" in `TODOS.md` (upstream
ignores ASCII case) is not settled here.

### 1b. `sketch.solve` and `sketch.inspect`

**Superseded in part (owner, 2026-11-21, see "Decisions"):** #23's `sketch.inspect` and `sketch.solve` stand. This
section now specifies the fields stage 1 adds to #23's report and the registry definitions that read it.

Both are upstream commands in the ledger's scope (`not_started`). They are ported at `578451de`
from `crates/engine/src/schema/sketch_session.rs` (`SolveResult`) and
`crates/engine/src/schema/inspect.rs` (`SketchInspected`). Params of both: `{ sketch?: sketchRef }`.
Neither solves: they report the sketch as the last entry left it.

`sketch.solve` result:

```ts
{
  status: "solved" | "failed";  // upstream's values; SolveReport.status "ok" is "solved"
  dof: number;                   // -1 after a failed solve, as SolveReport
  failing: string[];             // SolveReport.conflicting
  profiles: number;
  redundant: string[];           // NuoCAD: SolveReport.redundant
}
```

`sketch.inspect` result (fields marked N are NuoCAD's additions):

```ts
{
  id: string;                    // the sketch.create step id
  name: string | null;
  plane: { origin: Vec3; x_dir: Vec3; y_dir: Vec3; normal: Vec3 };
  status: "solved" | "failed";
  dof: number;
  fully_constrained: boolean;    // dof === 0 and status solved
  failing: string[];
  redundant: string[];           // N
  open: boolean;                 // N: being edited
  finished: boolean;             // N: closed and solved, so consumers may build from it
  freedom: "per_entity" | "omitted"; // N: see below
  curves: Curve[];
  points: Point[];
  constraints: ConstraintRow[];
  profiles: ProfileRow[];
  profile_error?: string;        // N: SketchView.profileError
  loose_ends: {                  // N: looseEnds() of src/sketch/ends.ts
    open: { point: string; curve: string }[];
    untied: { point: string; curve: string; touches: { point: string } | { curve: string } }[];
  };
}

type Curve =
  ( { type: "line"; start: string; end: string; start_at: Vec2; end_at: Vec2 }
  | { type: "circle"; center: string; center_at: Vec2; radius: number }
  | { type: "arc"; center: string; start: string; end: string;
      center_at: Vec2; start_at: Vec2; end_at: Vec2; radius: number } )
  & { id: string; construction: boolean; fixed: boolean;
      fully_constrained?: boolean; free?: ("radius")[] };   // free: N

interface Point {
  id: string; at: Vec2; world: Vec3; fixed: boolean;
  fully_constrained?: boolean;
  free?: ("x" | "y")[];          // N
}

/** One shape wherever a constraint is shown: here, in `changed`, and in a conflict's context. */
interface ConstraintRow {
  id: string;
  name: string;                  // constraintName(): "Horizontal", "Length", ...
  type: string;                  // ConstraintKind.kind
  // then the kind's own fields as src/sketch/model.ts names them: a, b, curve, point, at, flip
  value?: number;                // mm, or degrees for an angle
  driven: boolean;               // N: a reference dimension
  redundant: boolean;            // N: named in SolveReport.redundant
}

interface ProfileRow {
  index: number; area_mm2: number; centroid_sketch: Vec2;
  curves: string[]; holes: string[][];
  material: boolean;             // N: ProfileView.material
  pick: { curves: string[] } | { point: Vec2 };  // N: ProfileView.pick
}
```

Rules:

- `fixed`: a point is fixed when `SketchPoint.fixed` is set or a driving `fix` constraint names it;
  a curve when every point of `curvePoints(curve)` is.
- `arc.radius` is the distance from its centre to its start.
- `centroid_sketch` is the area centroid of the region, its holes taken out, computed with the
  polygon formula from the polylines the view already has (`loopPolyline` of the outer loop and of
  each hole, `src/sketch/profiles.ts:617`). It is exact for straight outlines and within the
  polyline's chord error for arcs and circles; tests compare it within 0.001 mm.
- An arc drawn clockwise reports `start` and `end` as the model stores them (the open item "Name a
  clockwise three-point arc's own points by role" in `TODOS.md` is not fixed here).
- `free` says which coordinate can still change: `x`, `y` for a point, `radius` for a circle. A
  point free in `x` and `y` may have one freedom (a point held on a slanted line): `dof` counts
  freedoms, `free` names coordinates.
- `fully_constrained` and `free` per entity come from solver probes. The sketch's probes are counted
  as `determined()` counts them (points plus circles); past `DETERMINED_PROBES` (150,
  `src/ops/replay.ts:32`), or when the solver throws, `freedom` is `"omitted"` and both fields are
  absent on every entity. Otherwise `freedom` is `"per_entity"`.
- Freedom is computed in a new optional method of the solver seam,
  `SketchSolver.freedoms?(model): { points: ReadonlyMap<string, readonly ("x" | "y")[]>; radii: ReadonlySet<string> }`,
  implemented in `PlanegcsSolver` as `determined()` is: the degrees of freedom with one coordinate
  pinned where it is (`coordinate_x`, `coordinate_y`, `circle_radius`), compared with the base. It
  probes only the points and circles `determined()` did not find determined. `Replayer` caches it by
  the sketch's content, as it caches `determined()`.
- Upstream fields not ported, listed in the definition's `rejected` and the ledger row's note:
  `world_plane`, `planar_dof`, `wires_solve`, `wire_constraints`, `profiles_3d`, `links`, `wires`,
  `visible`, a curve's and point's `link`, a point's `fixed_by`, a constraint's `param` and
  `expression`, ellipse, spline and conic curves.

### 1c. The change report and notices

Every mutation result (`OpResult` of an op, `amend`, `retract`, `resolve`, `undo`, `redo`) gains two
optional fields, absent when empty:

```ts
interface OpResult {
  // ...
  changed?: Changed;
  notices?: Notice[];
}

interface Changed {
  /** Sketches whose content differs between the document before and after this entry; at most
   *  20, the rest counted in `sketches_omitted`. */
  sketches?: {
    id: string;
    /** "created" or "removed": the sketch is on one side only, and the row has no other field. */
    change: "created" | "changed" | "removed";
    /** Points in both, moved more than 0.000001 mm. Ordered by distance moved rounded to
     *  0.000001 mm, largest first, then by point id as strings compare (`<`); at most 20. */
    moved?: { point: string; from: Vec2; to: Vec2 }[];
    moved_omitted?: number;
    /** Circles and ellipses in both whose radius (an ellipse's minor radius) changed more than
     *  0.000001 mm; at most 20, as `moved`. */
    resized?: { curve: string; from: number; to: number }[];
    resized_omitted?: number;
    /** Ids in the sketch before and gone after, in the sketch's order; at most 20 per list. */
    deleted?: { points: string[]; curves: string[]; constraints: string[] };
    deleted_omitted?: number;  // the ids the three lists leave out, together
    /** Constraints this entry created that its params did not ask for: ties to points it landed
     *  on and what a line inferred. Only on an op entry that recorded a decision with an
     *  `incidental` list (SketchDecision.incidental, src/ops/sketchops.ts:224); absent on amend,
     *  retract, resolve, undo and redo, and on the edits that record no decision (Trim, Break,
     *  Extend, the sketch fillet and chamfers, the rounded rectangle). At most 20. */
    inferred?: ConstraintRow[];
    dof?: { before: number | null; after: number | null };
                              // when they differ; null where the sketch does not solve (as sketch.inspect and sketch.solve)
    profiles?: { before: number; after: number; area_before: number; area_after: number };
                              // when the count differs, or the total area by more than 0.000001 mm²
  }[];
  sketches_omitted?: number;
  /** Bodies created, removed, or rebuilt as another shape; at most 20, the rest counted (and not
   *  measured) in `bodies_omitted`. */
  bodies?: {
    name: string;
    change: "created" | "changed" | "removed";
    volume_mm3: { before?: number; after?: number };
    faces: { before?: number; after?: number };
    edges: { before?: number; after?: number };
  }[];
  bodies_omitted?: number;
  /** Steps in the state before and after, other than this entry's own, whose status differs. The
   *  entry's own step is the op's step, or the target of an amend or retract; undo, redo and
   *  resolve have none. A step on one side only is not listed. At most 20, the rest counted in
   *  `steps_omitted` (the steps_broke notice counts all of them). */
  steps?: { step: string; command: string; before: StepStatus; after: StepStatus; error?: string }[];
  steps_omitted?: number;
}

interface Notice { code: string; what: string; entities?: string[]; entities_omitted?: number }  // entities: at most 20
```

How:

- One function, `diffStates(before, after, entry, replayer): Changed`, in a new file
  `src/ops/changed.ts`, compares two `ReplayState`s. `appendEntry` calls it with the state before
  the entry, the state after, and the entry as it landed (its kind, its step and, for an op, the
  decision it recorded). Every mutation passes `appendEntry`: ops, `amend`, `retract`, `resolve`,
  `undo`, `redo` and `sketch.cancel`. No command computes its own report.
- A sketch row with nothing to report besides its `id` and `change: "changed"` is left out (a
  `sketch.finish` changes the sketch's hash and nothing listed here).
- It is not computed for a preview (`PilotCadOps.preview`) nor for the trial of a sketch edit: only
  for the entry that lands. A retry with the same `operationId` returns the stored result, with the
  same `changed`.
- A body is `changed` when the name holds another `Body` object after than before. Volumes and
  counts come from `Replayer.measure`, which caches per body.
- Profiles come from `Replayer.profiles`, which caches by the sketch's hash.
- `deleted` lists ids only: positions of what is gone are not kept.

Notices, in `src/ops/notices.ts`, each a rule over `before`, `after` and `Changed`:

| Code | When | `what` | `entities` |
|---|---|---|---|
| `profiles_changed` | A sketch's regions differ, and the entry neither created nor deleted a curve in it. A region is keyed by its outer loop's curves and each hole's curves, and the regions compare as a sorted list, so a loop moved into another region's hole (two discs becoming a ring and its hole) or a region duplicated counts | "the regions of the sketch changed although no curve was added or removed: 1 before, 3 after" | the curves of the profiles' outer loops after |
| `open_ends` | On `sketch.finish`: `looseEnds().open` is not empty | "the sketch closes with 2 open ends" | the end points |
| `not_fully_constrained` | On `sketch.finish`: `dof` above 0 | "the sketch closes with 4 degrees of freedom: a later change can move it" | none |
| `steps_broke` | `changed.steps` has a step that went from `ok` to `failed`, `conflict` or `skipped` | "2 later steps no longer build" | the step ids |

A notice never refuses and never changes `evaluation.status`. `warnings` keeps its meaning (open
problems elsewhere on the path).

### 1d. Refusals that explain

| # | Today | Becomes | Where |
|---|---|---|---|
| 1 | `recovery`: "change the request (get_state lists the sketch's entities); nothing was changed" | "change the request (sketch.inspect lists the sketch's entities); nothing was changed" | `sketchRefused`, `src/ops/errors.ts:137` |
| 2 | An over-constraint refusal names ids in its text only | `context.conflicting`: a `ConstraintRow` for each named constraint that is in the sketch, at most 20 | `trial()` in `src/ops/cadops.ts`, from the failed trial's solve report; `src/ops/replay.ts:526` passes the ids on the failed result beside `cause` |
| 3 | `UnresolvedReference` lists candidates in `fix` and in `context.candidates` | With more than 5 candidates `fix` reads "use one of the 33 roles in context.candidates" | `unresolvedReference`, `src/ops/errors.ts:109` |
| 4 | A body name where a step id is expected (in `{all}`, in `[{step, role}]`, in a rebind): "the step exposes no entities" | `fix`: "B is a body, last built by step <id>: name that step"; `context.candidates`: that step id, which is `bodies.get(name).step`, the step that last shaped the body | `edgeRefError`, `src/ops/cadops.ts:1119` |
| 5 | An unknown step id: "the step exposes no entities", no candidates | `fix`: "no step <x> on the path: use one of the steps in context.candidates"; candidates: the steps that have a topology. `unresolvedReference` gains the noun `"steps"` beside `"roles"` and `"sketches"` | the same |

### Acceptance criteria

*(2026-11-21, as built on #23, see "Decisions": `sketch.inspect` and `sketch.solve` keep #23's checks
(`ownChecks`) and are in #23's `KEYS`, so `COMMAND_IDS` holds them, `NOT_LOGGED` in `tests/sessions.test.ts` lists
them and `listCommands()` lists them among #23's ids, not last (criterion 1, and 1a's and the testing plan's lines on
`KEYS`). Criterion 3's refusals come from #23's key check, not `validate`; an unknown sketch is `BadParams` at
`/sketch` and no open sketch `Disabled` (criterion 13; `docs/cad-api.md` §1). `tests/registry.test.ts` holds criteria
3 and 13 on a test definition without `ownChecks`, and criterion 6 compares `validate` and ajv on the two reads'
schemas directly. Stage 2 unifies the refusals.)*

The fixture "bracket" is: `sketch.create` on XY named `Bracket`; `sketch.line` with points
(0,0) (60,0) (60,10) (10,10) (10,40) (0,40), `closed`, `infer: true`; `sketch.dimension` of `l1` to
60 and of `l5` to 10; `sketch.circle.center` at (45, 5), radius 2.5. The fixture "loose L" is the
same `sketch.line` without `infer` and nothing else.

Registry and read path:

1. `ops.read` answers `sketch.inspect`, `sketch.solve`, `inspect.measure` and `sketch.export_dxf`.
   `ops.read("sketch.lin", {})` is `UnknownCommand`; `ops.read("sketch.line", {})` is `BadParams`
   at `/id`. `listCommands()` ends with `sketch.inspect`, `sketch.solve`; `COMMAND_IDS` has neither.
2. `tests/pilot.test.ts`, `tests/dxf.test.ts` and `tests/cadops-edges.test.ts` pass with three
   edits and no other: the pinned id list at `tests/cadops-edges.test.ts:162` gains the two reads
   (criterion 1), `:48` follows criterion 30, and `tests/pilot.test.ts:202` asserts
   `context.candidates` where it asserts `fix` today (criterion 29).
3. `ops.read("sketch.inspect", { skech: "x" })` is `BadParams` at `/skech`, and
   `{ sketch: 7 }` is `BadParams` at `/sketch`, from `validate` alone: `sketch.inspect.ts` and
   `sketch.solve.ts` contain no check of their own params.
4. `bun scripts/gen-catalogue.ts --check` passes. In `docs/cad-catalogue.overlay.json` the four
   reads carry `"registry": true` and `effects: "read-only"`, and a hand edit of one's
   `paramsSchema` makes `--check` fail.
5. A test that imports `src/ops/commands/index.ts` and calls `toJsonSchema` on every definition
   passes without initialising the kernel or the solver.
6. Every emitted schema compiles under ajv as JSON Schema 2020-12 (with `strict: false`, as
   `scripts/count-tool-tokens.ts:116` sets it, for the `x-kind` keyword). For `sketch.inspect` and
   `sketch.solve`, at least 3 valid and 5 invalid param objects each are accepted and refused alike
   by `validate` and by ajv on the emitted schema. The two reads with `ownChecks` are not compared:
   their own checks accept what their schema does not say (`null`, any case of `units`).
7. `CadRuntime` answers `{kind: "read", id: "sketch.solve", params: {}}` with what `ops.read`
   answers.

`sketch.solve` and `sketch.inspect`:

8. On the bracket, `sketch.solve` is `{status: "solved", dof: 5, failing: [], profiles: 2,
   redundant: []}`.
9. On the bracket, `sketch.inspect` has 7 curves and 9 constraints (`k1` to `k9`); every `*_at` and
   every `points[].at` equals the position `ops.sketches()` gives that point within 1e-9; `k8` is
   `{id: "k8", name: "Length", type: "length", curve: "l1", value: 60, driven: false,
   redundant: false}`.
10. Its profiles are one of 900 − π·2.5² mm² with `holes: [["c1"]]` and `material: true`, and one
    of π·2.5² mm² with `centroid_sketch` (45, 5) within 0.001 mm and `material: false`, areas
    within 1e-6 relative.
11. Its `free` is `["y"]` for `l2.end`, `l3.end`, `l4.end` and `l5.end`, `["x", "y"]` for
    `c1.center`, `["radius"]` for `c1`, and `[]` with `fully_constrained: true` for `l1.start` and
    `l1.end`; `freedom` is `"per_entity"`.
12. A sketch of 40 rectangles (160 points) answers `freedom: "omitted"`, no entity has
    `fully_constrained` or `free`, and `dof` is present.
13. `{sketch: "Bracket"}` and the step id answer alike; `{sketch: "nope"}` and, with no sketch
    open, `{}` are `UnresolvedReference` whose `context.candidates` is `["Bracket"]`.
14. After `sketch.finish`, `sketch.inspect` with `{sketch: "Bracket"}` answers with `open: false`,
    `finished: true` and the same curves.
15. On the loose L with one more line from (70, 0) to (80, 0), `loose_ends.open` equals
    `looseEnds(model).open`, and names both ends of that line.
16. `sketch.solve` and `sketch.inspect` append nothing: `revision` is the same before and after.

Change report and notices:

17. On the loose L, `sketch.dimension` of `l4` to 99: `changed.sketches[0].moved` holds `l3.end`
    from (10, 10) to (10, −33.261) and `l4.end` from (10, 40) to (10, 65.739), within 0.001
    (values of the planegcs solver); `profiles` is `{before: 1, after: 3, ...}`; `notices` holds
    `profiles_changed`.
18. On the bracket without its circle, drawing the circle: `profiles` is `{before: 1, after: 2,
    ...}` and there is no `profiles_changed` notice.
19. On the loose L, `sketch.constraint.horizontal_vertical` of `l1` (drawn horizontal): no `moved`,
    and `dof` is `{before: 10, after: 9}`.
20. On the bracket, a second `sketch.circle.center` at (45, 5): `changed.sketches[0].inferred` is
    one row, `{id: "k10", name: "Coincident", type: "coincident", a: "c1.center", b: "c2.center",
    driven: false, redundant: false}`, equal to the row `sketch.inspect` then gives for `k10`.
21. `solid.extrude` of the finished bracket by 5, named `Plate`: `changed.bodies` is one row,
    `change: "created"`, `volume_mm3.after` 5·(900 − π·2.5²) within 1e-6 relative, no `before`. A
    `solid.fillet` of radius 2 on the edge `side:l1|top`: `change: "changed"`, `after` below
    `before`. `undo`: `change: "changed"`, back to the first volume. A second `undo`:
    `change: "removed"`.
22. With that fillet in place, an `amend` of the extrude's `distance` to 1 (the fillet of radius 2
    then fails): `changed.steps` holds the fillet going from `ok` to `failed` with its error,
    `changed.bodies` holds `Plate` as `changed`, and `notices` holds `steps_broke`.
23. `ops.preview(...)` of a sketch edit answers a result without `changed` and without `notices`.
24. A retry with the same `operationId` and request answers a `changed` deep-equal to the first.
25. On a sketch of 12 rectangles, `sketch.move` of its 48 lines by (5, 0): `moved` has 20 rows and
    `moved_omitted` is 28. All 48 moved alike, so the rows are the first 20 point ids as strings
    compare.
26. `sketch.finish` of the loose L with the extra line: `notices` holds `open_ends` naming both
    ends, and `not_fully_constrained`. `sketch.finish` of a fully dimensioned closed outline: no
    notices.

Refusals:

27. No file under `src/` contains "get_state lists the sketch's entities".
28. On the bracket with `l2` dimensioned to 10 and `l6` to 40 as well, `sketch.dimension` of `l3`
    to 55 is refused, and `context.conflicting` holds the `ConstraintRow`s of `k2`, `k4`, `k6`,
    `k8` and `k9`, the ids its text names.
29. `solid.fillet` with one wrong role on the extruded bracket: `context.candidates` lists the
    roles and `fix` does not; with 5 or fewer candidates `fix` lists them as today.
30. `solid.fillet` with `{all: "Plate"}` (the body's name): `fix` names the body's step and
    `context.candidates` is that step id. With `{all: "nope"}`: candidates are the steps that expose
    edges. This changes `tests/cadops-edges.test.ts:48`, which pins the old `fix` text.

Process:

31. `sketch.inspect` and `sketch.solve` are `ported` in the ledger through `bun scripts/ledger.ts
    port`, in the commit that adds them; `CHANGELOG.md` names solidcraft `578451de`; `docs/cad-api.md`
    §1, §3 and §6 and the porting guide §4 rule 4 say that a registry command's schemas come from
    `src/ops/commands/`.
32. `scripts/test.sh --all` passes.
33. Each new test states its card: `protects=<the observable it protects>; fails_when=<the wrong
    result it rejects>; no_claim=<what green does not prove>`.
34. `bun scripts/bench-sketch-edit.ts` (new: 36 rectangles of 20 mm on a 6 by 6 grid, then 20
    `amend`s of one `sketch.dimension` to 20 different values, so no amend is answered from the
    replay's memo, printing the median time of an amend in ms) is run on the branch and, copied
    into a throwaway checkout, on the base commit, on one machine; the PR body records both
    numbers, and the
    branch's is at most 1.5 times the base's. Headless, the change report adds a profile search per
    edit (`Replayer.profiles`, cached by the sketch's hash), which the UI's snapshot runs anyway.

### Testing plan

| Layer | What | Count |
|---|---|---|
| Unit | `tests/schema.test.ts`: `validate` per builder, pointers, unknown keys; `toJsonSchema` against ajv (criteria 3, 6) | +14 |
| Unit | `tests/registry.test.ts`: lookup, `read` refusals, import without WASM, overlay freshness (1, 4, 5) | +6 |
| Unit | `tests/planegcs.test.ts`: `freedoms()` on a point on a slanted line, a fixed point, a free circle | +3 |
| Integration | `tests/sketch-inspect.test.ts`: criteria 8 to 16 through `PilotCadOps` | +10 |
| Integration | `tests/changed.test.ts`: criteria 17 to 26 | +11 |
| Integration | `tests/cadops-edges.test.ts`: criteria 28 to 30 | +3, 2 changed |
| Integration | `tests/pilot.test.ts:202` | 1 changed |
| Integration | `tests/runtime.test.ts`: the `read` request, also during a replay (7) | +2 |
| Session | `tests/sessions/sketch-distort.calls.json`: the loose L and the 99 mm dimension, so the design that criterion 17 reads is pinned by a golden file | +1 |

Reads are not log entries. The coverage gate of `tests/sessions.test.ts` reads `COMMAND_IDS`, which
the two new reads do not join, so it needs no edit.

### Rules for the implementing agent

1. Acceptance criteria are the `protects / fails_when / no_claim` profile of each test: the
   observable it protects, the wrong result it rejects, and what green does not prove. Never "make
   the tests pass".
2. Real code and real tests land in the same change; a placeholder, a stub assertion or a test
   deferred to a follow-up is not done.
3. Any change to a test, validator, CI step, timeout, tolerance, threshold, snapshot or suppression
   pragma is reported on its own line in your summary with its justification, before any other
   result. Three are expected: `tests/cadops-edges.test.ts:48` and `:162`, and
   `tests/pilot.test.ts:202` (criterion 2).
4. A reported command names the command and its observed result (exit status, counts, the failing
   line); a command you did not run is not reported, and stderr is never silenced in a command you
   cite.
5. Your report is a claim until the parent re-executes it: say what you verified, what you reused,
   and what you could not check.
6. New code goes in new files; `src/ops/cadops.ts` and `src/ops/replay.ts` get hooks only, and the
   one move named in 1a (`sketchesOf` and `profileViewParts` into `src/ops/views.ts`, unchanged).
   Other workspaces edit `src/ops/sketchops.ts` in parallel: do not reformat or reorder it.

### Order and effort

| Part | Why in this order | Effort (human / CC) |
|---|---|---|
| 1a schema builder, registry, read path, overlay generation | 1b defines its commands with it | ~2 days / ~1.5 h |
| 1b `sketch.solve`, `sketch.inspect`, `freedoms()` | 1c and 1d reuse `ConstraintRow` | ~1.5 days / ~1 h |
| 1c `diffStates`, notices | independent of 1b but for the row shape | ~1.5 days / ~1 h |
| 1d refusals | smallest, last | ~0.5 day / ~20 min |
| Ledger, CHANGELOG, docs, session | with the commit of each part | ~0.5 day / ~20 min |

Each part is its own commit and passes `scripts/test.sh --all`.

### Rollback

Everything is additive: two optional result fields, four registry entries, one runtime request, one
optional solver method. Reverting the PR restores the previous behaviour; no log written with it
differs (reads and reports are never entries), so no saved design depends on it. The overlay's four
generated entries are restored by `git revert` with the rest.

### Files

| File | Change |
|---|---|
| `src/ops/schema.ts` | New: builders, `Infer`, `validate`, `toJsonSchema` |
| `src/ops/registry.ts` | New: `CommandDef`, `defineCommand`, `ReadContext`, `REGISTRY` |
| `src/ops/commands/index.ts` | New: the list of definitions |
| `src/ops/commands/sketch.inspect.ts`, `sketch.solve.ts` | New: the two ported reads |
| `src/ops/commands/inspect.measure.ts`, `sketch.export_dxf.ts` | New: the two existing reads as definitions with `ownChecks` and no `read` function |
| `src/ops/changed.ts` | New: `Changed`, `diffStates` |
| `src/ops/notices.ts` | New: `Notice`, the four rules |
| `src/ops/cadops.ts:29` | `OpResult` gains `changed`, `notices` |
| `src/ops/cadops.ts:566` | `execute` on a read: the generic text |
| `src/ops/views.ts` | New: `sketchesOf`, `profileViewParts` and the `profileViews` cache, moved from `src/ops/cadops.ts:1757` |
| `src/ops/cadops.ts:453`, `:552` | `sketch.exportDxf`, `inspect.measure` call `read`; add `read`, `sketch.inspect`, `sketch.solve`; `listCommands()` |
| `src/ops/cadops.ts:1119` | `edgeRefError`: refusals 4 and 5 of 1d |
| `scripts/bench-sketch-edit.ts` | New: criterion 34 |
| `src/ops/cadops.ts` (`appendEntry`, `trial`) | Call `diffStates` and the notices; `context.conflicting` |
| `src/ops/errors.ts:109`, `:137` | Refusals 1 and 3 of 1d |
| `src/ops/replay.ts:526`, `:638` | The conflicting ids on the failed result; a cached `freedoms()` beside `determined()` |
| `src/sketch/solver.ts`, `src/sketch/planegcs.ts` | `freedoms?()` on the seam and in `PlanegcsSolver` |
| `src/runtime/protocol.ts:84`, `src/runtime/runtime.ts` | The `read` request and its answer |
| `scripts/gen-catalogue.ts` | Registry entries generate their overlay fields |
| `docs/cad-catalogue.overlay.json`, `docs/generated/cad-tools.md`, `spec/cad-catalogue.generated.ts` | Regenerated |
| `docs/solidcraft-port-ledger.json`, `.md` | Two rows `ported`, through `scripts/ledger.ts` |
| `docs/cad-api.md`, `docs/solidcraft-porting-guide.md`, `CHANGELOG.md` | Criterion 31 |
| `tests/` | The testing plan |

## Decisions

| Date | Decision | By |
|---|---|---|
| 2026-11-21 | A command's single definition lives in source (`src/ops/commands/`), and the catalogue overlay's schema fields are generated from it. This replaces the earlier decision that validation arrives when the runtime loads the overlay's `paramsSchema`. Reason: extensions register commands at run time and cannot edit a docs file. | Owner |
| 2026-11-21 | Stage 1 seeds the registry with the four reads and a generic `read(id, params)`. | Owner |
| 2026-11-21 | Plans and specs live as markdown under `docs/` and are referenced from `TODOS.md`. | Owner |
| 2026-11-21 | The schema builder is NuoCAD's own code (`src/ops/schema.ts`, about 300 lines), not a library. The param meanings are NuoCAD's own, refusals keep the wording of `badParams`, and the browser bundle gets no validator that compiles code at run time. ajv stays a test dependency that checks the emitted schemas. | Owner |
| 2026-11-21 | The MCP server exposes a few generic tools, not one tool per command. This replaces gate decision d1a (`docs/cad-api.md` §6: every catalogue entry a tool, 189 tools, about 170 KB of definitions). | Owner |
| 2026-11-21 | The MCP support includes the voice notes recorded with a design: which step each follows, its transcript, and its audio on request ("Voice notes" under "Stages"). | Owner |
| 2026-11-21 | `sketch.inspect` and `sketch.solve` are #23's (sketch package 5, `src/sketch/inspect.ts`, its Sketch Report window and runtime request), not stage 1's own port. Stage 1 rebases onto #23 once it lands: #23's report becomes the read behind the registry definitions, and stage 1 adds only its own fields on top (`free`, `loose_ends`, each profile's `material` and `pick`, `open`, `finished`, each constraint's `redundant`). Reason: #23 had them first, is in review, and main's package 8 tests expect its shape. | Owner |

## Open decisions, with a recommendation each

1. **When stage 4 (the MCP adapter) is built.** The owner's order of 2026-10-19 is a hand-testable
   app before any AI workflow. Stages 1 to 3 change the op layer that tests and the UI use, and
   stand on their own. Recommended: build 1 to 3 as they fit beside the UI port, and decide stage 4
   when the sketcher's open units of "Continue the UI port" (`TODOS.md`) are in.
   Overtaken 2026-11-23: the owner had stage 4 built as a library (#41) before stage 2.
2. **Commands upstream does not have.** A whole sketch in one call and `{inside, outside}` picks
   have no upstream id. Recommended: a call that is only a shorter way to say several commands is an
   expander into a batch, so the log holds upstream's vocabulary alone; a new param on an upstream
   command (`{inside, outside}` in `profiles`) is a NuoCAD addition noted in the ledger row, as
   `{point}` picks were.
3. **`operationId` at the MCP boundary.** The contract asks for a fresh UUID per call, and a
   language model has no random source. Recommended: optional at the MCP boundary, minted by the
   adapter and returned; `expected_revision` stays required, and a call repeated after a lost reply
   is then refused as stale with the changelog that shows it landed. `PilotCadOps` keeps requiring
   it.
4. **Whether the UI shows notices.** Stage 1 only returns them. Recommended: not in stage 1; decide
   with the sketcher UI package, since "the regions changed" is as useful to a person as to an
   agent.
5. **Who transcribes a voice note.** Three ways, each with what it costs:
   - The browser's speech recognition while recording (Web Speech API): no download, but Chrome
     sends the voice to Google's servers, Firefox has none, and a note added by the CLI or
     recorded over a replay gets none.
   - A speech model run locally in a worker (Whisper through WASM or WebGPU): a one-time download
     of about 75 to 150 MB, then offline and private; transcribes in the background after a note
     is recorded, and on request for notes recorded before.
   - A cloud speech service: the best accuracy, but the voice leaves the machine, it costs per
     minute, and it needs a key.

   Recommended: the local model, since a design's voice notes are personal and NuoCAD's runtime
   needs no network today; a transcript records which model made it (`by`) so a better one can
   redo it later.
