# Plan: the MCP support as a library a host picks from, changes and extends

Written 2026-11-22 on the branch that packages NuoCAD (step E1 of
`docs/plans/2026-11-18-extensions-mesh-assemblies.md`, `docs/library.md`). Status: **decided** (owner,
2026-11-22, "Decisions"); built, except what E2 and E3 leave ("Built so far"). It amends stage 4 (the MCP adapter) of `docs/plans/2026-11-21-agent-interface.md` and adds
entries to the package of `docs/library.md`. Nothing below depends on whether NuoCAD is open-sourced.

"What an embedding app needs" was added later on 2026-11-22, from the requirements of the first embedding app,
Wingwright Studio, for an MCP server of its own. That section is **proposed**, for the owner's review; the
points that are the owner's to decide are under "Open, with a recommendation each".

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

## Built so far

Started 2026-11-22 on branch `ungerik/mcp-library-tools` and merged 2026-11-23 as #41, ahead of stage 2 (the mutating commands into the registry):
the parts below talk to the runtime through the protocol only, so stage 2 enriches them without changing them.

- **The runtime side:** the protocol's tag (`nuocad: 1` on every message, `serveRuntime` listening with
  `addEventListener`; TODOS "Mark the worker protocol as NuoCAD's"), further clients over a `MessagePort` (`connect`),
  each with its own held meshes (`RuntimeSession`), the pushed revision notice to the other clients (the app redraws
  what an agent changed), the `commands`, `describe` and `check` messages with the registry counter, a `state` request,
  the revision a read answered for, and a caller's `operationId` on a mutation.
- **`nuocad/mcp`:** `toolContext`, `nuocadTools` with `read`, `execute`, `list_commands`, `describe_command`,
  `get_state`, `amend`, `retract` and `resolve`; `commands`, `exclude`, `prefix` and `override` with the annotation
  rule; `defineTool`, `wrapTools`, `callTool`, `listTools`, `renderCompact`, `defaultInstructions`;
  `nuocadResources` (the design's state and log, the commands), `defineResource` (fixed or a URI template),
  `definePrompt`.
- **`nuocad/mcp/server`** (2026-11-23): `createServer` over the SDK's low-level `Server` (see "To check"), with the
  host's name, version, instructions, tools, resources and prompts, `tools/list_changed` on a pushed
  `commands.changed`, resource subscriptions told of a pushed revision; `serveStdio`; `streamableHttpHandler`, a
  session and an SDK server per client over one context, with a Host and Origin check against loopback names. The
  `nuocad-mcp` command (`package.json` `bin`) is the default assembly; `--commands` and `--tools` pick as
  `nuocadTools` does.
- **Changed from the sketch below:** the tools are built without a context (`nuocadTools(options)`, and likewise
  `nuocadResources(options)`, given the tools' `commands`, `files` and `external`, and `defaultInstructions(options)`);
  the context is passed when they are listed and called (`listTools(tools, ctx)`, `callTool(tools, name, args, ctx)`,
  a handler's second argument), so `createServer` takes `context` beside `tools`. Reason: a tool is then a value independent of
  any runtime, as principle 1 has it, and a host tool's handler gets the context the same way NuoCAD's do.
- **Until stage 2:** a command the registry does not hold yet is listed as mutating, and `check` checks its keys only
  (`registered: false`). *(Changed 2026-12-23: `list_commands` and `describe_command` give its sentence and full schema
  too, generated from the catalogue overlay; before, they gave its keys only.)*
- **Also changed:** `streamableHttpHandler` takes the server's options, not a built server: an SDK server holds one
  transport, so the handler builds one per client session. zod is not a peer of NuoCAD's: the SDK depends on it and
  declares it as its own peer, and NuoCAD imports none of it.
- **Built 2026-11-23, after the owner chose to build the rest before shipping:** `batch`, `get_history`,
  `get_operation`; the `file` tool with `file.save` and `doc.open` (registry definitions with effects `file-io`) and
  `nodeFileHandlers`, which `nuocad-mcp` serves; the `external` tool with host handlers (`nuocadTools({external})`), the
  runtime's `check` before each, an unhandled command hidden and refused as `Unavailable` (a new error code); one
  registry with `registerExtension` (steps, reads and external commands), its counter pushed as `commands.changed`;
  `defineCommand` and the schema builder in `nuocad/sdk`; an extension step as a `CommandDef` whose `build` generates
  ordinary owned steps, rebuilt by difference, locked, with `changed.values`; the log's `unit` (several entries undone
  as one) and `owner`/`local`. The tests: `tests/extensions.test.ts`, `tests/mcp-extensions.test.ts` (the extension half
  of "Testing").
- **Built 2026-12-20, exports to a path:** the `file` tool also takes a read-only export whose handler the host passes
  in `files` (`nodeFileHandlers` holds `file.save_mesh`, `sketch.export_dxf` and `file.export_step`): the read runs without `path` and the
  handler writes its file inside the root, with an export record kept with the design. `read` refuses a path for such a
  command, naming the file tool, so its `readOnlyHint` stays true. `file.save` takes upstream's `also_export`. The
  extensions plan's "Exports written to files" has the details.
- **Changed from the extensions plan:** a generated step keeps the step id its command minted (the extension step
  records `{local: stepId}` in `decided.generated`), not an id derived from the owner's and the local name; an amend in
  place keeps it all the same. A builder runs in the runtime's process, not a worker of its own (that plan's open
  point "Where a builder runs"). It reads the steps on the path before its step, their params as amended
  (`BuildContext`), not measures of the steps it refers to (that plan's "The builder"). Units advance the revision once per entry, and are undone as one.
- **Not built:** from the extensions plan's E2 and E3, beyond what this plan needs:
  the log header's `requires` and a file opening "without the extension", `release` of owned steps, the builder
  worker and the lock file, versions checked against a file.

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
| `defineResource(def)`, `definePrompt(def)` | tools | A resource or a prompt of the host's, beside NuoCAD's ("What an embedding app needs") |
| `createServer({name, version, tools, resources, prompts, instructions})` | server | An MCP server over the tools, for any transport the SDK has |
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

## What an embedding app needs

Proposed 2026-11-22, for the owner's review. An embedding app may want an MCP server of its own that reuses NuoCAD's
tools and adds its own commands; the example throughout is the first such app, Wingwright Studio, with its aviation
commands. An app's server is built in the app's repository, not here. The parts above let a host pick, change and extend the tools.
They do not yet let it bring its own resources and prompts, run a command outside the runtime, or list commands that
were registered in another process. This section closes those six gaps.

### The example: an Electron app with its runtime in a worker

- As a browser build and as an Electron app. In Electron the MCP listener lives in the main process (Node). NuoCAD's
  runtime runs in a Web Worker in the app window (`nuocad/worker`), and Studio registers its extensions there before
  the first document opens.
- Its aviation tools are extensions registered in code. An extension adds steps (each with a builder that generates
  ordinary NuoCAD steps), reads, external commands, or a mix of them: a wing extension has a step and reads, and an
  airfoil extension may hold nothing but an external command (`registerExtension` asks for one command of any kind).
- Aerodynamic analysis (AeroSandbox) runs in a Python helper process that the main process starts. It is not CAD
  runtime work, so it never runs in the worker.

So the server and the runtime are in different processes, the commands an agent needs are registered where the server
cannot import them, and one of those commands runs beside the server instead of in the runtime.

```ts
// An Electron main process (Studio's case), sketched.
import { RuntimeClient } from "nuocad";
import { nuocadTools, nuocadResources, toolContext, defineResource, definePrompt, defaultInstructions } from "nuocad/mcp";
import { createServer, streamableHttpHandler } from "nuocad/mcp/server";

const ctx = toolContext(new RuntimeClient(portTransport(windowPort))); // the window's worker, over a MessagePort
const server = createServer({
  name: "wingwright-studio",
  version: app.getVersion(),
  instructions: defaultInstructions(ctx) + studioNotes,
  tools: nuocadTools(ctx, {
    external: {
      // Runs here, beside the server: the analysis is Studio's, not the runtime's.
      "studio.wingwright.wing/analyse": async (params, h) => {
        const wing = await h.read("studio.wingwright.wing/measures", { step: params.wing }); // through the runtime
        const polar = await aeroSandbox.polar(wing.value, params); // Studio's Python helper
        return { structured: polar, revision: wing.revision };
      },
    },
  }),
  resources: [...nuocadResources(ctx), defineResource({ uri: "wingwright://airfoils/{name}", name: "Airfoils", read: readAirfoil })],
  prompts: [definePrompt({ name: "design_wing", description: "A wing for a span and a mass", arguments: [/* … */], render })],
});
http.createServer(streamableHttpHandler(server)).listen(8765, "127.0.0.1");
```

### 1. The server a host builds

`createServer` takes everything a host sets, and `serveStdio` takes the same options:

| Option | What | Studio's |
|---|---|---|
| `name`, `version` | The server's identity in the client's `initialize` | `wingwright-studio`, the app's version |
| `instructions` | The server instructions. `defaultInstructions(ctx)` is NuoCAD's text, a string the host extends or replaces | NuoCAD's, plus how the Wingwright steps relate to the parts they generate |
| `tools` | The tool list (`nuocadTools`, host tools, wrappers) | NuoCAD's tools with an external handler |
| `resources` | `nuocadResources(ctx)` and the host's own: `defineResource({uri, name, mimeType, read})`, a URI template for a family of them | the airfoil catalogue |
| `prompts` | The host's prompts: `definePrompt({name, description, arguments, render})`. NuoCAD ships none | "design a wing for a span and a mass" |

The transport is stdio (`serveStdio`) or Streamable HTTP. `streamableHttpHandler(server)` is a Node request handler
that the host mounts on a listener of its own, so the host picks the port and binds it to loopback, as `docs/design.md`
"Local MCP in browser and Electron" has it. An Electron main process uses the second.

The runtime is reached in process (`toolContext(runtime)` with a `CadRuntime`) or through the `Transport` of
`src/runtime/client.ts` (`toolContext(new RuntimeClient(transport))`) to a runtime in a worker, another process or a
server. Studio's case needs two things NuoCAD does not have yet:

- **A second client of a worker's runtime.** `serveRuntime` answers the one scope it is given, the window's. It gains
  further clients over `MessagePort`s: a `connect` message carries a port, and the port gets its own hello and is
  answered by the same `CadRuntime`. In Electron the main process makes a `MessageChannelMain`, sends one end to the
  window, and the window hands it to the worker. The host adapts the main process's end to `Transport` in a few lines,
  which `docs/library.md` shows when the stage lands.
- **A revision notice to the other clients.** A mutation through one client pushes `{kind: "revision", revision}` to
  every other client, so the UI shows what the agent changed and the resources' update notice of stage 4 has its
  source. Today the protocol answers requests only; a pushed message is an envelope without an `id`, and
  `RuntimeClient` passes it to a listener.

NuoCAD's own stdio server is the first user of `createServer`: `nuocad-mcp` is `createServer({name: "nuocad", …})`
with the default tools and resources over a headless runtime, served by `serveStdio`.

### 2. Reads and external commands from an extension

An extension's manifest (`extension.json`) lists commands, not only steps, each with its effect class:

- **Steps** (`mutating`): the value schema and the builder, as the extensions plan has them.
- **Reads** (`read-only`): a param schema, a result schema and a function in the extension's module that answers from
  the document's read view (the `ReadContext` of `src/ops/registry.ts`), appending nothing. Studio's
  `studio.wingwright.wing/measures` answers a wing's area, aspect ratio and mean aerodynamic chord from its step
  values. An agent calls it through `read`, like NuoCAD's own reads.
- **External commands** (`external`): a param schema and a result schema, and no implementation in the runtime. The
  external tool hands one to a handler the host passes when it builds the tools (`nuocadTools(ctx, {external})`),
  since the work runs outside the runtime, in Studio's case in the AeroSandbox helper.

How an external handler gets at the document: its second argument is the tool context. `h.read(id, params)` reads
through the runtime (the extension's own reads included) and answers with the revision it read. A handler does not
change the document. To keep a result with the design it calls `h.execute` with a command that stores one (step V1 of
the extensions plan, results and overlays), with the revision it read as `expected_revision`, so the result lands
through the pipeline, the log and undo like any change.

How its result returns: the handler answers `{structured, text?, revision}`. The tool renders `text` with the compact
renderer when the handler gives none, and passes `revision` through, so an agent knows which state of the design the
answer describes. A handler that throws becomes a tool error, not a crash of the server.

Before the handler runs, the tool asks the runtime to check the params (the `check` message below), so one validator,
NuoCAD's schema builder, answers for every command and the tools layer stays without one. An external command no
handler of this server takes (standalone NuoCAD with the Wingwright zip, or a host that passed none) is hidden from
`list_commands` and `describe_command` there, and a call to it is refused as `Unavailable` with the reason: registered,
but nothing in this server runs it. The runtime never runs an external command, and `execute` refuses one with the
name of the external tool.

### 3. Commands listed across processes

The server does not import the registry, so in Studio's Electron app it cannot see what Studio registered in the
worker. It asks the runtime, through new messages of `src/runtime/protocol.ts`:

| Request | Answer | Used for |
|---|---|---|
| `{kind: "commands", filter?}` | `{kind: "commands", registry, list}`, each entry `{id, effects, summary, signature}` | `list_commands`; the ids in `read`'s, `execute`'s and the external tool's descriptions; which tool takes a command |
| `{kind: "describe", id}` | `{kind: "described", ok: true, command}` (summary, param and result schemas as JSON Schema 2020-12, variants, an example call), or an unknown-id refusal with candidates | `describe_command`; the schema a `BadParams` refusal carries |
| `{kind: "check", id, params}` | `{kind: "checked", ok: true, params}` (normalised), or the `BadParams` refusal | an external command's params before its handler runs |
| pushed: `{kind: "commands.changed", registry}` | none | refreshing the tool descriptions |

`registry` is a counter the runtime raises each time a command is registered. The tools layer keeps the last list per
counter, so a client listing tools costs no round trip while nothing was registered. The `commands` pick of
`nuocadTools` filters the list the runtime answers.

**The tool descriptions refresh.** A description that names commands is a function of the command list, evaluated when
a client lists the tools. When the runtime pushes a higher counter, the server sends `notifications/tools/list_changed`
(it declares the `tools.listChanged` capability), and a client that listens lists the tools again with the new ids.
Correctness does not depend on the notice: `read`, `execute` and the external tool look a command up in the runtime
when they are called, so a client that ignores the notice still reaches a late command through `list_commands`.
Studio registers its extensions before the first document opens, so for Studio the list is fixed before an agent
connects; the notice is for extensions loaded later (the zip loader, E5) and scripts (E9).

### 4. One registry

The extensions plan's step registry (its step E2) and the agent-interface plan's `CommandDef`
(`src/ops/registry.ts`, stage 1) are one registry. An extension step is a `CommandDef` with `effects: "mutating"`
whose `build` is the extension's builder (the builder contract, E3). An extension read is a `CommandDef` with a
`read`. An external command is a `CommandDef` with `effects: "external"` and no implementation. An embedding app
registering in code and the zip loader both go through the one registration call that NuoCAD's own commands use.

The MCP tool list is not derived from the registry (since 2026-11-21 the tools are generic). An extension's commands
are reached through `execute`, `read` and the external tool, and found through `list_commands` and
`describe_command`. The extensions plan's "The step registry" says so. Extension command ids follow the extensions
plan's open point "How an extension and its steps are named" (recommended: `<extension id>/<command>`), not upstream's
grammar that `CommandDef.id`'s comment names.

### 5. The schema builder in the SDK

`nuocad/sdk` exports types only today. With E2 it also exports `defineCommand`, the schema builder of
`src/ops/schema.ts` (`length`, `point2`, `oneOf`, `optional`, `describe`, …, and `Infer`) and its param meanings,
so an extension defines its commands as NuoCAD's are defined. It then gets the same validation and refusals, the same
JSON Schema in `describe_command`, and the dialogs E7 generates from a schema. The builder stays NuoCAD's own code
(agent-interface decision of 2026-11-21), so an extension brings no validator. `nuocad/sdk` still has no DOM and
imports nothing of the app.

At minimum, the change report of an extension step says which of its values changed: `changed.values`, a list of
`{path, from, to}` with a JSON Pointer into the step's values (`/sections/2/chord`), beside the rows of NuoCAD's own
entity tables that its generated steps changed (bodies, faces). Whether an extension also adds entity kinds of its own
(a wing section, a control surface) is the owner's ("Open, with a recommendation each").

### 6. The MCP SDK as a shared package

`@modelcontextprotocol/sdk` stays an optional peer dependency of `nuocad/mcp/server` only ("Decisions"). It is a
shared package under the rule of the extensions plan's "Embedding": NuoCAD's and an embedding app's `package.json` keep
it at the same range. If the SDK makes zod a peer dependency of its own,
zod is shared too ("To check when stage 4 is specified").

### Where each part lands

| Part | Delivered by |
|---|---|
| `createServer` with name, version, instructions, resources and prompts; `defineResource`, `definePrompt`; `streamableHttpHandler`; `nuocad-mcp` as its first user | agent-interface stage 4 |
| External handlers passed to `nuocadTools`; the `check` message | stage 4 |
| The `commands` and `describe` messages, the counter, the pushed `commands.changed`, `tools/list_changed` | stage 4 (the counter with E2) |
| Further clients of a worker's runtime over a `MessagePort`; the pushed revision notice | stage 4 |
| One registry; reads and external commands in the registry and the manifest; `defineCommand` and the schema builder in `nuocad/sdk` | E2 (built 2026-11-23 for what this plan needs; the zip manifest is E5) |
| An extension step as a `CommandDef` whose `build` is its builder; extension reads run with builders; `changed.values` | E3 |

Effort: about +3 days human / +3 h CC on top of stage 4 and E2 [estimated].

## Package

| Entry | What | Dependencies |
|---|---|---|
| `nuocad/mcp` | The tools layer above | none beyond `nuocad` |
| `nuocad/mcp/server` | The server layer above | `@modelcontextprotocol/sdk`, an optional peer dependency and a shared package ("The MCP SDK as a shared package") |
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
- **An embedding app builds its server** (the stage-4 acceptance line for hosts): a test host registers an extension
  fixture with a step, a read and an external command in a runtime served over a `MessageChannel`, as a worker serves
  it, and builds its server with `createServer` (name `test-host`, a resource and a prompt of its own, a handler for
  the external command). A client from the MCP SDK sees that name, finds the three commands through `list_commands`
  and `describe_command`, answers the read through `read`, and runs the external command through the external tool;
  the handler reads through the runtime and its result carries the revision it read. A command registered after the
  client connected brings `tools/list_changed`, and `execute`'s description then names it. An external command
  without a handler is absent from `list_commands` and refused as `Unavailable`.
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

## Open, with a recommendation each

These come from "What an embedding app needs" and are the owner's to decide.

1. **Whether an extension adds entity kinds of its own** (a wing section, a control surface), with entity tables, so
   change reports, selectors and the candidates of an `UnresolvedReference` refusal cover them. Recommended: not in
   E2 or E3. An extension step's change report says which values changed (`changed.values`), its generated geometry
   is reported through NuoCAD's own tables, and an agent names a section by its path in the step's values. Entity
   kinds of an extension wait until an agent has to name one in a NuoCAD command (a fillet along a control surface's
   hinge line). Reason: an entity table lives in the core's fold, so an extension's table makes its rows part of every
   change report and of the core's contract with every extension. The extensions plan's "Open" holds the same point.
2. **Where an extension's read runs.** Recommended: where its builder runs, under the builder's rules (the extensions
   plan's open point "Where a builder runs": a worker of its own, no network, a time limit). Running it in the runtime's
   worker saves a hop but runs a zip's code beside the kernel. For an extension an app registers in code, as Studio
   does, either is safe; the zip route decides.
3. **An external command no handler of the server takes:** hidden from `list_commands` and refused as `Unavailable`,
   or listed with a mark. Recommended: hidden, as "Reads and external commands from an extension" has it, so an agent
   is never offered a command it cannot run there.

## To check when stage 4 is specified

- Whether the SDK's high-level server takes a JSON Schema input as it is, or only its own schema objects. If only its
  own, the server layer drives the SDK's low-level server, and a host with a server of its own adds its tools to
  NuoCAD's list (`defineTool`) instead of the other way round. **Checked 2026-11-23 (SDK 1.32.2):** `McpServer.registerTool`
  takes zod schemas only, so the server layer drives the low-level `Server`, and a host adds its tools with
  `defineTool`.
