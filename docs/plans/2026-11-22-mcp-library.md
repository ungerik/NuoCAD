# Plan: the MCP support as a library a host picks from, changes and extends

Written 2026-11-22 on the branch that packages NuoCAD (step E1 of
`docs/plans/2026-11-18-extensions-mesh-assemblies.md`, `docs/library.md`). Status: **decided** (owner,
2026-11-22, "Decisions"); nothing here is built. It amends stage 4 (the MCP adapter) of `docs/plans/2026-11-21-agent-interface.md` and adds
entries to the package of `docs/library.md`. Nothing below depends on whether NuoCAD is open-sourced.

## What the owner asked (2026-11-22)

The MCP functionality is offered as a library as well as a server, in a way that a host can pick and choose from,
modify and extend. A host is an embedding app (Wingwright Studio first), a server that runs NuoCAD's runtime, or an
agent harness that calls tools without MCP (Pi, the Anthropic SDK's tool use, the eval of stage 4).

So stage 4's server is not one fixed program. It is the default assembly of parts that a host can also assemble
differently:

- **Pick:** take some of the tools, and limit which commands the generic tools accept (only `sketch.*` and
  `inspect.*`, say).
- **Modify:** change a tool's name, description or server instructions, replace the text renderer, and wrap every call
  (approval, logging, auth, an `operationId` minted per call).
- **Extend:** add the host's own tools beside NuoCAD's, with the same access to the runtime, and have commands the
  host or its extensions register show up in `list_commands` and `describe_command` without a new tool.

## Principles

1. **A tool is a value.** `{name, title, description, inputSchema, outputSchema, annotations, handler}`, with JSON
   Schema 2020-12 from the registry's schema builder (`src/ops/schema.ts`). A server is a function of a list of tools.
   No module registers anything when it is imported, so a host that imports one tool gets one tool.
2. **Three layers, each usable without the next.**
   - **The commands** (`nuocad`, exists after stages 1 and 2): the runtime protocol (`src/runtime/protocol.ts`),
     `read(id, params)` and `execute(id, params, meta)`, and the registry's definitions, from which describe and list
     are answered.
   - **The tools** (`nuocad/mcp`, new): the tool definitions, the context they run in, the compact renderer and the
     wrappers. No MCP SDK, no DOM, no transport. An agent harness without MCP uses this layer alone.
   - **The server** (`nuocad/mcp/server`, new): binds a list of tools to an MCP server and a transport (stdio,
     Streamable HTTP, the loopback of `docs/design.md` "Local MCP in browser and Electron"). The `nuocad-mcp` command
     is this layer with the default tools over a headless runtime.
3. **The tools talk to a runtime only through the protocol.** A tool's context holds a `RuntimeClient` (or anything
   with its `request`), so one tool list serves a headless runtime, a runtime in the host's worker, the open browser
   tab and a runtime on a server (`docs/plans/2026-11-21-remote-runtime-findings.md`). This is `docs/design.md`'s rule
   that the MCP front end knows protocol and routing but no CAD semantics.
4. **A change never tells an auto-approving client less than the truth.** Upstream's rule for annotations
   (`docs/cad-api.md` §6) holds for a changed tool too: an override that would mark `execute` read-only, or drop
   `destructiveHint` from the file tool, is refused when the tool list is built. Narrowing a tool's commands may make
   its annotations stricter, never looser.
5. **NuoCAD's own server uses the same parts a host uses.** `nuocad-mcp` is a few lines over the public functions, so
   the default assembly is the documentation of how to assemble one, and is tested as such.

## The surface, sketched

```ts
import { loadCadRuntime } from "nuocad";
import { nuocadTools, defineTool, wrapTools, toolContext, defaultInstructions } from "nuocad/mcp";
import { serveStdio } from "nuocad/mcp/server";

const runtime = await loadCadRuntime();
const ctx = toolContext(runtime); // or toolContext(new RuntimeClient(transport))

// Pick: a subset of the tools, and the commands read and execute accept.
const tools = nuocadTools(ctx, {
  commands: ["sketch.*", "solid.extrude", "inspect.*"], // list_commands and describe_command see only these
  exclude: ["retract"],
  prefix: "cad_", // cad_read, cad_execute: for a host whose server has tools of its own
  override: { execute: { description: (d) => `${d}\nLengths are in mm; prefer whole numbers.` } },
});

// Extend: a host tool, with the same context (the runtime, the renderer, meta helpers).
tools.push(defineTool({
  name: "wing_section",
  description: "Add a wing section from an airfoil name and a chord.",
  inputSchema: { /* JSON Schema */ },
  annotations: { destructiveHint: false },
  handler: async (args, ctx) => ctx.execute("wing.section", args, ctx.meta("Add a wing section")),
}));

// Modify every call: approval, logging, an operationId per call.
const wrapped = wrapTools(tools, async (call, next) => {
  log(call.name, call.args);
  return next(call);
});

await serveStdio({ name: "studio-cad", version: "1.0.0", tools: wrapped, instructions: defaultInstructions(ctx) + studioNotes });
```

| Function | Layer | What it does |
|---|---|---|
| `toolContext(runtime)` | tools | The context every tool gets: `read`, `execute`, `batch` over the protocol, `describe`, `list`, `meta(intent)` (expected revision from the last snapshot, `operationId` minted), `render(result)` |
| `nuocadTools(ctx, options)` | tools | The default tools of stage 4 (`read`, `execute`, the file and external tools, `batch`, `list_commands`, `describe_command`, `amend`, `retract`, `resolve`, `get_state`, `get_history`, `get_operation`), each also exported on its own (`readTool(ctx)`, …) |
| `defineTool(def)` | tools | A tool of the host's; checks the name and the schema when the list is built |
| `wrapTools(tools, ...wrappers)` | tools | Wrappers around every handler, outermost first; a wrapper may refuse, change the arguments or the result |
| `defaultInstructions(ctx)`, `renderCompact` | tools | The server instructions and the renderer, as values a host edits or replaces |
| `nuocadResources(ctx, options)` | tools | The design and catalogue resources and their update notice, picked like the tools |
| `createServer({tools, resources, instructions})` | server | An MCP server over the tools, for any transport the SDK has |
| `serveStdio(options)`, `streamableHttpHandler(options)` | server | The two transports a host needs most |
| `nuocad-mcp <file.nuocad>` | server | The default server over a headless runtime; `--commands`, `--tools` pick as `nuocadTools` does |

What `commands` limits holds at every door: `read` and `execute` refuse a command outside it as an unknown id (with
candidates from inside it), `list_commands` and `describe_command` do not show it, and `batch` refuses the whole batch.
A host that wants a rule per call (refuse `solid.fillet` above 20 mm) writes a wrapper.

## Extending through the registry, not through tools

A command a host or an extension registers (steps E2 and E3 of the extensions plan: the step registry and the builder
contract) is in the registry, so the generic tools take it: `list_commands` lists it, `describe_command` answers its
schemas, `execute` runs it. That is the preferred way to extend, since the command then also lands in the log, replays,
and is usable from the UI and from tests. A host tool (`defineTool`) is for what is not a command: a lookup in the
host's own data, a picture, a call that composes several commands the way stage 5's expanders do.

## Package

| Entry | What | Dependencies |
|---|---|---|
| `nuocad/mcp` | The tools layer above | none beyond `nuocad` |
| `nuocad/mcp/server` | The server layer above | `@modelcontextprotocol/sdk`, an optional peer dependency |
| `bin: nuocad-mcp` | The default server | the same, and the core's peers |

`tests/library.test.ts`'s rule extends to both entries: they import nothing of the app, React or three. `nuocad/mcp`
imports nothing of the MCP SDK either.

## Changes to stage 4 of the agent-interface plan

- Its "stdio server over a headless runtime" is `nuocad-mcp` over the server layer, and the adapter is split into the
  tools and server layers above.
- The tool names its spec fixes are the defaults; a host may prefix or rename them.
- Its tests add those of "Testing" below. Effort: about +2 days human / +2 h CC on stage 4's ~1.5 weeks / ~1 day.
- `docs/library.md` gains the two entries and a section "An MCP server of your own" when the stage lands.

## Testing

- Every tool `nuocadTools` builds has an input schema that ajv compiles; each tool is called once over a headless
  runtime, through the context and not through MCP, as an agent harness without MCP would.
- `commands: ["sketch.*"]`: `execute` of `solid.extrude` is refused as unknown with sketch candidates, `list_commands`
  holds no `solid.` id, `describe_command` refuses it, a batch with it lands nothing.
- An override of a description or a prefix shows in the tool list; an override that marks `execute` read-only is
  refused when the list is built.
- Wrappers run outermost first and may refuse; a refusal reaches the client as a tool error, not a thrown exception.
- A host tool defined with `defineTool` reads and executes through the same runtime and sees the revision the other
  tools moved.
- A command registered at run time (an extension test fixture) appears in `list_commands` and runs through `execute`
  with the tool list unchanged.
- The server layer: a client from the MCP SDK over its in-memory transport lists the tools and builds the plate of
  `tests/sessions/plate.nuocad`; `scripts/package-check.sh` runs `nuocad-mcp` from the installed tarball under Node.

## Decisions

| Date | Decision | By |
|---|---|---|
| 2026-11-22 | The MCP support is offered as a library a host picks from, changes and extends, as well as a server ("What the owner asked"). | Owner |
| 2026-11-22 | The server layer uses the official MCP SDK (`@modelcontextprotocol/sdk`), as an optional peer dependency of `nuocad/mcp/server` only; `nuocad/mcp` imports nothing of it. Reason: the SDK follows the spec's changes, and a host with its own server already uses it. | Owner |
| 2026-11-22 | `nuocad/mcp`'s tool value is the neutral shape for every harness: a name, a description, a JSON Schema input and a handler answering `{structured, text}`. An adapter to a harness without MCP is a few lines in `docs/library.md`, not a dependency of the package. | Owner |
| 2026-11-22 | A host does not replace a default tool's handler: it wraps it (`wrapTools`), or excludes it and defines a tool of its own under that name. Reason: a replaced handler would keep NuoCAD's annotations without NuoCAD's behaviour. | Owner |

## To check when stage 4 is specified

- Whether the SDK's high-level server takes a JSON Schema input as it is, or only its own schema objects. If only its
  own, the server layer drives the SDK's low-level server, and a host with a server of its own adds its tools to
  NuoCAD's list (`defineTool`) instead of the other way round.
