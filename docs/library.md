# NuoCAD as a library

NuoCAD ships as a built npm package, `nuocad`, beside the app. An embedding app (Wingwright Studio first) installs it
pinned to a version and never compiles it: the tarball holds JavaScript and type declarations and installs with npm
under Node, without bun or TypeScript 7. This is step E1 of
[the extensions plan](plans/2026-11-18-extensions-mesh-assemblies.md) (the packaging step); the step registry and the
extension SDK (E2, E3) widen the surface below.

## Licence

`nuocad` is licensed under the [Business Source License 1.1](../LICENSE) (`BUSL-1.1`). Embedding it in an internal
tool, or using it for evaluation, testing or development, is free. Embedding it in any product, software, hardware or
service made available to third parties outside your organization — free or paid — requires a commercial licence
(`erik@erikunger.com`, [unger.software](https://unger.software/)). `nuocad-kernel.wasm` inside `nuocad` contains
OpenCascade, which is under the LGPL 2.1: a host that hands it out ships `dist/lib/nuocad-kernel.LICENCES.txt` with it and
offers its source, the archive of the release that file and `NOTICE` name. The sketch solver is under permissive licences;
ship the list of them, `dist/lib/sketch-solver.LICENCES.txt`, with it.
The types of NuoCAD's geometry kernel that the package holds are licensed apart, under "MIT OR Apache-2.0" (`kernel/NOTICE`).

## Install

Each version `vX.Y.Z` has `nuocad-X.Y.Z.tgz` on its GitHub release (`.github/workflows/publish.yml`); the
first was `v0.1.0` (2026-12-20):

```
npm install https://github.com/ungerik/NuoCAD/releases/download/vX.Y.Z/nuocad-X.Y.Z.tgz
```

A host that needs a version between releases installs a tarball packed from a checkout: run `bun install --frozen-lockfile`,
`scripts/kernel/sketch-file.sh`, and `scripts/kernel/fetch.sh` (or `scripts/kernel/dev.sh release`, which needs Docker,
where no module is published for the checkout's sources), then `npm pack` in the repository (it builds first) and
`npm install ./nuocad-X.Y.Z.tgz` in the host.

The geometry kernel is part of `nuocad`: NuoCAD's own WebAssembly module with OpenCascade inside (23 MB, 5.2 MB as Brotli),
beside the sketch solver's file (1.6 MB). The host's bundler emits both. A host that only runs the core (a server, a script)
installs nothing else.

React and three are **peer dependencies**: the host installs them, and NuoCAD uses the host's copy. Keep each shared package
at the same range in both `package.json` files. React and react-dom are optional peers for `nuocad/viewer` and `nuocad/ui`.
Only the full editor needs `@react-three/fiber` and `three`, except that reading OpenEXR, TIFF and TGA images in
Blender files also needs `three` (without it those images are left out with a warning and their surfaces keep a plain
colour). For TypeScript install the matching React types.

**Coming from 0.18 or earlier:** OCCT was a peer then. Remove `replicad` and `replicad-opencascadejs` unless you use them
yourself, the `replicad-opencascadejs/wasm?url` import, and `occt` from `serveRuntime({ occt })` and `loadCadRuntime({ occt })`,
which take `kernel` now, only for a file served from elsewhere. `nuocad` exports `initKernel` in place of
`initReplicadKernel`.

**Coming from 0.21.0 or earlier:** the class `PilotCadOps` is now `DesignOps`, and `nuocad` no longer exports the old name.
Replace it in your code, in imports and in types. Nothing else about the class changes. The entry `nuocad/replicad`, which ran
a design on the kernel before NuoCAD's own, is gone, with `NUOCAD_KERNEL` and `?kernel=replicad`. A design is read by the rules
of the version that opens it: a step that an older version built by another rule can come out differently ([cad-api.md](cad-api.md)), but a STEP import keeps the size it had.
An in-process runtime that you pass to `toolContext` needs `request`, `aside`, `connect` and `disconnect`; it is no longer asked
for `handle`.

## Entries

| Entry | What | Loads a DOM? |
|---|---|---|
| `nuocad` | The CAD runtime: `loadCadRuntime`, `CadRuntime` (one request/response protocol), `DesignOps` (the operations, called directly), `initKernel` and `initSketchSolver` (to create a kernel or solver directly), `RuntimeClient` and `Transport` (the UI's end), `registerExtension` (for a runtime in process: "Extensions"), the log file (`parseLog`, `serializeLog`; `loadableCommands()` is the command set a log may name, builder steps such as `file.insert_step` included), the project container/tree/ignore/screenshots/PNG helpers (`readProject`, `writeProject`, `readDesignFile`, `readZipPreview`, `projectToEntries`, `entriesToProject`, `diffEntries`, `createIgnoreMatcher`, `screenshotsOf`, `addScreenshot`, `applyAutoPreview`, `encodeMaxPng`, `recompressPngMax`), and the platform-agnostic storage backends (`StorageRegistry`, `OpfsBackend`, `GitHubBackend`, `DropboxBackend`, `GoogleDriveBackend`, `OneDriveBackend`, `S3Backend`) | no |
| `nuocad/sdk` | Types: the protocol (`Request`, `Response`, `Snapshot`, `OpCall`), results and errors, and `Tessellation` (a body's triangles: `DisplayTessellation` or `PrintTessellation`; a snapshot's `meshes` carry the display kind); how an extension defines commands (`ExtensionDef`, `defineCommand` and the schema builder: `object`, `length`, `point2`, `optional`, …) and file-format importers (`FileImporter`, `ImportInput`, `ImportOutput`, `ImportError`, `GlbScene`, `GlbMesh`, `GlbNode`, `MeshMaterial`, `MeshTexture`, `TextureWrap`, `linearHex`, `linearOf`, `srgbByte`, `texturesOf`, `imageMime`, `beyondAFan`, `decodeImage`, `decodeModelImage`, `resizeImage`, `Rgba8`, `encodePng`, `errorText`) ("Extensions") | no |
| `nuocad/worker` | `serveRuntime`: serves a runtime from the host's Web Worker, to the page and to further clients over a `MessagePort`; `registerExtension` | no (a worker) |
| `nuocad/kernel` | OpenCascade through NuoCAD's kernel module, for shapes of the host's own: `loadKernel` and the types of its requests and answers ("The kernel by itself") | no |
| `nuocad/kernel.wasm`, `nuocad/sketch-solver.wasm` | The two WebAssembly files, for a host that serves them itself | — |
| `nuocad/mcp` | The MCP tools, resources and prompts as values, without the MCP SDK: `nuocadTools`, `viewTools`, `userTools`, `userResources`, `withUserAnswer`, `defineTool`, `wrapTools`, `toolContext`, `callTool`, `listTools`, `nuocadResources`, `defineResource`, `definePrompt`, `renderCompact`, `defaultInstructions`, `modelTools` ("Agent tools") | no |
| `nuocad/mcp/server` | An MCP server over them with the official SDK (an optional peer): `createServer`, `serveStdio`, `streamableHttpHandler`, `nodeFileHandlers` (saves/opens `.nuocad` ZIPs, unpacked project directories, and bare `.jsonl` logs, auto-generating `preview.png` headlessly; also opens solidcraft designs, `.sc`), `designContents`, `nodeImageReader`, `nodeStepReader`, `nodeMeshReader`, `nodeDesignReader`, `nodeLinkFiles`, `nodeLinkedDesignReader`, `nodeDesignTarget`, `nodeDesignWriter`, `nodeWhereUsed`, `linkHandlers`, `findLinkFile`, `withLinkStates`, `LocalFsBackend`, `LocalGitBackend`, `headlessViewEndpoint`, `viewerResource`, `FILE_INSTRUCTIONS` (and types `LinkEntry`, `LinkFiles`, `WhereUsed`; "An MCP server of your own", "Pictures without a browser"); Node only | no |
| `nuocad-mcp` (bin) | NuoCAD's own MCP server over stdio: `npx nuocad-mcp [design.nuocad \| project-dir \| log.jsonl \| design.sc]`, or `npx nuocad-mcp` alone, which works in the NuoCAD tab linked to `nuocad-bridge` when there is one ("An MCP server of your own") | no |
| `nuocad-bridge` (bin) | The local bridge on 127.0.0.1: `npx --no-install nuocad-bridge` where the tarball is installed (a bare `npx` would fetch a public package of that name), paired from Preferences › Compute & MCP; runs Unlimited-SVG on a local vLLM and configured programs, and relays a local agent's MCP calls into the NuoCAD tab that turned on Agent access (needs the optional peer `@modelcontextprotocol/sdk`; `docs/compute-bridge.md`) | no |
| `nuocad/viewer` | `DesignViewer`, an independent read-only React viewport for a snapshot, with camera and display settings and PNG capture | on mount |
| `nuocad/ui` | `mountNuoCAD`: the app in an element of the host's page, with the options `runtime`, `theme` (`"dark"`, the default, `"light"`, or any built-in/host theme id; the user's choice in Preferences wins), `themes` (host-provided `ThemeDefinition[]`), `preferences` (where the user's settings are kept, below), and `mcpTutorial` (optional `McpTutorialOptions` overriding Web/Electron edition detection, app name, MCP URL, or tutorial opener for Help › MCP Tutorial and Preferences › Compute & MCP); also exports theme helpers (`parseThemeFile`, `parseVsCodeThemeFile`, `importThemeJson`, `serializeThemeFile`, `createVividThemeColors`, `BUILT_IN_THEMES`; [docs/themes.md](themes.md)) | yes |
| `nuocad/ui/style.css` | The app's compiled Tailwind v4 + component stylesheet, scoped under `.nuocad-root` so it does not reset host elements outside the mount container | — |

The entries without a DOM import nothing of the app, and `nuocad/mcp` loads neither the MCP SDK nor the CAD kernel
(`tests/library.test.ts` checks both).

## Headless: Node, Bun, a server

```ts
import fs from "node:fs";
import { loadCadRuntime, readProject } from "nuocad";

const read = readProject(new Uint8Array(fs.readFileSync("plate.nuocad")));
if (!read.ok) throw new Error(read.error.what);
const runtime = await loadCadRuntime(); // under Node both .wasm files are found by themselves
await runtime.request({ kind: "open", log: read.project.log });
const measured = await runtime.request({ kind: "measure" });
```

`request` answers every request with a value and never throws. The value is there at once, unless OpenCascade crashed: then
it is a promise, while the kernel starts again, the design is built anew and the request is tried once more. A change that
crashes it again is refused with `KernelFailed` and nothing changed, and what is asked meanwhile is answered afterwards, in
order. Every session is pushed `kernel.restarted`. A session's `push` runs inside the runtime's work, so it does not call the
runtime back: ask later, as `RuntimeClient` and the MCP server do. `handle` is the same without that: always synchronous, and after a crash it
refuses whatever needs a solid, until a `request`. For `file.convert` and `design.convert` (a
solidcraft design), which are asynchronous, `handle` answers a `failed` value pointing to `aside`. Call
`runtime.aside(req)` instead: it returns a `Promise<Response>` for those and `null` for every other request. A custom
in-process runtime adapter passed to `toolContext` (`InProcessRuntime`) has `request`, `aside`, `connect` and
`disconnect`. `runtime.ops` is the open document's `DesignOps`, for calling operations as the tests and an agent do (each mutation takes `Meta`: intent, expected
revision, operation id). The kernel module loads once per process, and several runtimes share it and keep their documents apart.
Each runtime has a sketch solver of its own, made from one compiled file.

A runtime frees the bodies its designs no longer reach, between two requests. So a `Body` read from `runtime.ops` is good
until the runtime's next request ([kernel-api.md](kernel-api.md), "Who holds a body").

## The kernel by itself

```ts
import { loadKernel } from "nuocad/kernel";

const session = (await loadKernel()).open();
const frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] } as const;
const box = session.run({ op: "primitive", solid: { kind: "box", size: [10, 20, 30] }, frame });
if (box.ok) console.log(session.run({ op: "measure", body: box.value.body }));
session.close(); // frees its bodies
```

It is the instance the runtime of the same process or worker runs on, so the file loads once, and a session apart, so nothing
a host builds touches a design. Requests, answers, failures and who frees a body are in [kernel-api.md](kernel-api.md). NuoCAD
itself asks its kernel by the same requests since 2027-01-01. While it is an alpha, the API can still change between versions.

## Read-only React viewer

Import the component and the scoped stylesheet. Each viewer takes a full `Snapshot` from the runtime or a worker.
For example, request `{ kind: "snapshot" }` from a `RuntimeClient` and pass the reply's `snapshot` after checking
`reply.kind === "snapshot"`. Omit `refresh` so the result includes **every** body mesh. A saved project or log
must first be opened by a runtime. The viewer itself needs no runtime, editor mount, WebGL or worker.

```tsx
import { useRef } from "react";
import type { Snapshot } from "nuocad/sdk";
import { DesignViewer, type DesignViewerHandle } from "nuocad/viewer";
import "nuocad/ui/style.css";

export function PartPreview({ snapshot }: { snapshot: Snapshot }) {
  const view = useRef<DesignViewerHandle>(null);
  return (
    <DesignViewer
      ref={view}
      snapshot={snapshot}
      width={640}
      height={400}
      initialSettings={{ showGrid: false, visualStyle: 0 }}
    />
  );
}
```

The viewer fills its container's width. The optional pixel dimensions set the aspect ratio and drawing resolution
(default 640 × 400). It fits the first design unless given an `initialCamera` (an `OrbitCamera` in mm and radians).
Pass a new snapshot or `hiddenBodies` set of body names to update the scene while keeping the camera. Use a React
`key` per project to start over. Multiple viewers can share a page and a snapshot. Each owns its navigation and
display settings. There are no editing tools, design commands or global keyboard listeners.

- Drag to orbit, middle-drag to pan, or zoom with the mouse wheel or a pinch. By default a trackpad swipe pans
  and Shift+swipe orbits. You can also use the compass and toolbar. Focus the viewer for arrow
  keys, Ctrl+arrows to pan, Ctrl+1 through Ctrl+7 for standard views, F6 to fit and Home for the isometric direction.
  The optional `navigation` prop overrides individual `DEFAULT_NAVIGATION` preferences, for example
  `navigation={{ free_orbit: true, browser_scroll_wheel: "always_zoom" }}`.
- Display settings include grid, origin, orthographic or perspective projection, automatic orthographic face views,
  vertical field of view (15–90°, `perspectiveFov` in radians), and the four `VISUAL_STYLES` in order from 0 to 3
  (shaded with edges, shaded, wireframe, shaded with hidden edges).
- A ref exposes `getCamera()`, `getSettings()`, `fitView()` and `await capturePng(width?, height?)` for the
  current picture without controls. The software renderer draws body meshes, appearances and visible sketch
  curves on a dark background; imported materials show in their plain colours without texture images. Editor
  overlays, reference images and decals are omitted. Large assemblies can take longer to redraw than in the
  WebGL editor.

## In a browser host

The host writes a worker module, so its own bundler emits it and the two `.wasm` files (Vite shown):

```ts
// cad.worker.ts
import { serveRuntime } from "nuocad/worker";

void serveRuntime();
```

```ts
// main.ts
import { mountNuoCAD } from "nuocad/ui";
import "nuocad/ui/style.css";

const runtime = new Worker(new URL("./cad.worker.ts", import.meta.url), { type: "module" });
const app = mountNuoCAD(document.getElementById("root")!, { runtime });
await app.ready; // the runtime answered its first snapshot, or the app shows why it did not start
```

`nuocad/worker` names both files with `new URL(…, import.meta.url)`, which the bundler follows. A host whose bundler does
not do that serves the files itself (`nuocad/kernel.wasm`, `nuocad/sketch-solver.wasm`) and passes their addresses:
`serveRuntime({ kernel, sketch })`.

`app.ready` comes with the sketch solver. OpenCascade (23 MB) may still load then: sketches, parameters and construction geometry that
needs no body work already, a call that needs a solid is answered once it is there, with every later call of any client behind it, and the
app says so. A client of your own sees it as `RuntimeClient.kernelLoading`, and `RuntimeClient.kernel` settles when it
loaded or did not. Create the worker as early as you can, before the code that mounts NuoCAD has loaded: the client asks a
runtime that was ready first for its hello.

Vite: set `worker.format: "es"` and add `nuocad` to `optimizeDeps.exclude`; pre-bundling moves the files its
`new URL(…, import.meta.url)` points at. (The app's
project worker, which reads the file Open picks and writes the file Save writes, does that work on the page when its
file is not found, so Open and Save still work, only on the main thread.)

Give the mount element a size: `nuocad/ui/style.css` scopes its resets and semantic CSS variables under `.nuocad-root`
so it does not resize `html`, `body`, or `#root` or override an embedding host's own `:root` tokens. One NuoCAD is
mounted per page (its state is one store; `mountNuoCAD` throws while another is mounted). It mounts again only on the
runtime it was first mounted on (it throws for another), since the store holds that runtime's design; a host that
replaces its worker reloads the page. NuoCAD's `dark` class sits on its own `.nuocad-root`, never on the page's
`<html>`, so a host's own dark mode stays the host's. The viewport and geometry colours, whose variable names are
generic (`--accent`, `--border`, `--text`), live in a style sheet rule for `.nuocad-root`, so a host's own variables
of those names are left alone (in a browser with adopted style sheets; without them they go on the root element);
unmount removes that sheet. Unmount puts the page root's theme properties, `data-theme`,
`data-theme-id`, and adopted theme `CSSStyleSheet` back as they were and leaves the runtime running: the host owns it
and terminates its worker itself. Host-provided themes (`MountOptions.themes`, E7) are registered while mounted and
cleared on unmount; only they may carry CSS (`css`, applied with remote fetches stripped and every rule scoped to
`.nuocad-root`). Custom themes imported in Preferences › Appearance keep their colours only: an imported file's `css`
is ignored, not stored or applied. They persist under `nuocad.themes` in the configured `preferences.storage` (or in
memory when `storage: null`), which is their source of truth: an import, delete or Cancel re-reads it and is refused,
with the reason in the gallery, when it cannot be read or written. They sync across tabs. [docs/themes.md](themes.md) has the theme file
format with its `cad` section, the theme preferences, and how to build a host theme with the helpers. The read-only viewport ships separately as `nuocad/viewer`.
The rest of step E8 (embedding editing tools in a host's shell) remains open in the extensions plan.

```ts
mountNuoCAD(el, {
  runtime,
  theme: "com.example.studio",
  themes: [{ id: "com.example.studio", label: "Studio", appearance: "dark", colors }],
});
```

The mounted editor includes File › Open… and Save As…, with the Browser Workspace, local files and folders,
GitHub, Dropbox, Google Drive, OneDrive and S3. Folder access needs a Chromium-based browser or the desktop app.
Browser sign-in for Dropbox, Google Drive and OneDrive needs the registered `/oauth-callback.html` page at
`https://nuocad.com`, `http://localhost:5173` or `http://localhost:5174`. Other origins show access token
fields. The browser always uses a personal access token to write to GitHub.

The user's settings (Preferences, custom themes, voice note keys, browser compute/MCP settings and the storage
configuration) are kept in the page's `localStorage` under keys that start with `nuocad.`
(`nuocad.prefs`, `nuocad.themes`, `nuocad.voice`, `nuocad.compute`, `nuocad.storage.v1`), so they sit beside the host's
own keys. A host may keep them elsewhere through the `preferences` option (`PrefsOptions`; `nuocad/ui` exports it with
`PrefsStorage` and `Prefs`): `storage`, an object with the Web Storage shape (`getItem`, `setItem`, and an optional
`subscribe(key, listener)` through which it reports another tab's writes), or `null` to keep them only for the page's
life; `key`, the key in place of `nuocad.prefs` (the other `nuocad.*` keys stay under their names in that storage, or in
memory when `storage` is `null`); and `defaults`, a partial `Prefs` for the settings the user has not chosen. A change is
written at once, and only the settings the user chose are written, so defaults you change in a later release still reach
every setting a user left alone. NuoCAD's own storage hears other tabs through the browser's `storage` event;
`unmount()` stops listening, to that and to your storage's `subscribe`.

In the browser, storage credentials stay in memory unless the user ticks Remember. Then `nuocad.storage.v1`
also holds the tokens and S3 keys in plain text in the configured preferences storage. With `storage: null`
they last only for the page's lifetime. This option controls settings. Designs in the Browser Workspace use
the origin's private file system (OPFS) separately.

NuoCAD's own app keeps a copy of a design with unsaved changes in case of a crash (Preferences › General). A mounted
NuoCAD does not: the host keeps its designs. The setting is dimmed there.

```ts
mountNuoCAD(el, { runtime, preferences: { key: "myapp:nuocad", defaults: { length_decimals: 3 } } });
```

Every message of the runtime protocol carries the tag `nuocad: 1`, so the host's own messages in the same worker are
neither answered nor taken for the runtime's hello. `serveRuntime` listens with `addEventListener` and leaves the
worker's `onmessage` to the host.

### A second client of the worker's runtime

An agent's server (or anything else) beside the page talks to the same runtime over a `MessagePort`. Post one end to
the worker; the runtime says hello on it and answers it like the page, and a change through either is pushed to the
other (`RuntimeClient.onPush`, `{kind: "revision", revision, document, section?}`). The optional `section` counts
changes to the section on show since the design opened. It is absent until the first change. Refresh the view
when this count changes even if `revision` stays the same.

```ts
const { port1, port2 } = new MessageChannel();
runtimeWorker.postMessage({ nuocad: 1, kind: "connect", port: port2 }, [port2]);
const agent = new RuntimeClient(port1); // a Transport: postMessage and onmessage
await agent.ready;
// … and when the agent is done:
await agent.close(); // the runtime stops pushing to it; a MessagePort's close event does not fire in every engine
```

A replay the page runs is its own: the agent keeps reading the open design (which the replay locks against changes, so
a mutation is refused as `Disabled` until it ends), not the prefix the page shows.

In Electron the main process makes a `MessageChannelMain`, sends one end to the window, which posts it to the worker as
above, and adapts its own end to `Transport` (`postMessage`, and `onmessage` called with `{data}`).

## Agent tools (`nuocad/mcp`)

NuoCAD's MCP tools are values: a name, a description, a JSON Schema input, annotations and a handler answering
`{structured, text}`. A host picks some, limits the commands they accept, renames and re-describes them, wraps every
call, and adds tools of its own; an agent harness without MCP calls them directly. The design and its decisions:
[the MCP library plan](plans/2026-11-22-mcp-library.md).

```ts
import { loadCadRuntime } from "nuocad";
import { callTool, defineTool, listTools, nuocadTools, toolContext, wrapTools } from "nuocad/mcp";

const ctx = toolContext(await loadCadRuntime()); // or toolContext(new RuntimeClient(port)) for a runtime in a worker
const tools = wrapTools(
  nuocadTools({ commands: ["sketch.*", "solid.extrude", "inspect.*"], prefix: "cad_" }),
  async (call, next) => (log(call.tool.name, call.args), next(call)), // approval, logging, auth: outermost first
);
const definitions = await listTools(tools, ctx); // what a client lists: names, descriptions, schemas, annotations
const r = await callTool(tools, "cad_execute", { id: "sketch.create", params: { plane: "XY" }, intent: "a sketch", expected_revision: 0 }, ctx);
// r.structured: the result as JSON; r.text: the compact rendering; r.isError: a refusal (never a throw)
```

- **The tools:** `read` (read-only commands), `execute` (mutating ones), `batch` (several mutations as one change,
  all or none; `"$0"` names what step 0 made, `"$0.created.curves.1"` a value of its result, `"$0~3:top"` the top of a pattern's third copy, `"${0.created.bodies.0}"` a value inside a longer name; one undo takes it back),
  `list_commands`, `describe_command`, `get_state`, `get_history` (the log's entries, each with its unit and whether it
  is on the design's path), `get_operation` (whether a change sent with an `operationId` landed), `amend`, `retract`,
  `resolve`, and `file` and `external` (below). A mutation carries `intent` and `expected_revision`, and optionally an
  `operationId` (a retry with the same one returns the committed result; a resend after a file it read changed or is
  gone is refused as `Conflict` at `/operationId`), `expected_document` (the design id) and `expected_files` (what
  each file the call names held, in the order it names them; a mismatch is `Conflict`; `edit.try`'s
  `apply` carries both, and `batch` and `amend` read files as `execute` does). Exclude any with `exclude`.
- **File and external commands run in the host:** the runtime holds no files and runs no external command, so the host
  passes handlers by command id: `nuocadTools({files: {"file.save": save, "doc.open": open}, external: {"my.ext/analyse":
  analyse}})`. A handler gets the params the runtime checked against the command's schema and the context, and answers
  `{structured, text?, revision?}` (the revision of the design it read or wrote) or `{error}`. The `file` and `external`
  tools are listed only with handlers, and a file-io or external command without one is hidden from `list_commands`
  and `describe_command` and refused as `Unavailable`. `nodeFileHandlers({root, file, project, contents, onFile, onUnsavedRecord, fetch})` from
  `nuocad/mcp/server` are the file handlers over Node's file system, confined to `root` (`contents` takes
  `designContents(file)` read before opening `file`, so a change made while reading it is caught at the first save;
  default: what `file` holds when the handlers are created; `onFile(file, revision)` reports each
  `doc.open` and `file.save`: the path, so `nodeStepReader` and `nodeLinkFiles` can take a dynamic `projectDir` getter, and
  the revision the file holds, for `unsaved` below; after `doc.open` of a solidcraft design, which becomes a new design
  without a file, the path is `null`; `onUnsavedRecord()` reports each export evidence record added
  before a `.nuocad` save, and also fires after saving a bare `.jsonl` log when evidence remains unsaved; `FILE_INSTRUCTIONS` tell an agent to save).
  These handlers also serve [design links](design-links.md). `doc.link` returns a short link as text. For a design
  link over 500 characters it writes a page beside the design (`<design>.link.html`, or `design.link.html` in
  `root` without a file). An explicit `path` must end in `.html` and can never replace the design's own file.
  `doc.open_link` opens an editable copy and calls `onFile(null, revision)`. It fetches files from public HTTPS
  addresses by default. Pass `fetch: null` to disable those requests. Pass
  `linkFiles: nodeLinkFiles({root, projectDir, own})` (`own`: the design's own file, so that no link leads back to it)
  and merge `linkHandlers(linkFiles, stepFiles, designReader)` into `files` on
  `nuocadTools` to serve `component.links`' host fields, `component.update_links`, and `component.relink`. Pass `linkedDesigns: nodeLinkedDesignReader({root, projectDir, own})`
  (the `designReader` above) to let `component.insert_design` and `component.replace_with_link` name a design file by its path,
  `designTarget: nodeDesignTarget({root, projectDir})` to let `component.extract` write the files of one component or several,
  `designWriter: nodeDesignWriter({root})` to let `component.edit_in_place` write to a linked design's file (with `designTarget` for a new file),
  `whereUsed: nodeWhereUsed({root, own})` (`own`: a getter returning the open design's file path) to let `inspect.where_used` scan design files under a folder, and
  `ownDesign` (a getter returning the open design's file path, for `file.revert_saved`, `timeline.compare_saved` and `timeline.use_rebuilt`; `inspect.where_used` takes it from `nodeWhereUsed`'s `own`).
  Writing a design file (`file.save` and `nodeDesignWriter`) takes a lock file `.<name>.lock` beside it for the moment of the write;
  a lock older than 30 s is taken over unless the program that holds it still runs on the same computer (then after 10 minutes).
  A handler in `files` for a
  read-only export (`nodeFileHandlers` has `file.save_mesh`, `sketch.export_dxf`, `file.export_face_dxf`,
  `file.export_step`, `file.package`, `inspect.failure_report` and `sketch.solver_report`) lets the `file` tool write
  that export to a `path`, with an export record kept with the design for design exports; the export's read checks its
  params, and `read` refuses a `path` for it, naming the `file` tool.
- **Pictures:** `viewTools(endpoint)` gives `screenshot` and `view` (including `view.state`, `view.render`,
  `view.pick`, `selection.get` and `select.*`). The tools send their requests to a
  `ViewEndpoint` the host draws with: `render(request)` answers a PNG and the camera it was taken from, `state(session)`
  the view's state. The open NuoCAD tab is one (`docs/plans/2026-12-18-agent-views.md`, V2); `viewTools(null)` lists
  the tools and answers `Unavailable`. A reply's picture is `ToolResult.images`, written as an MCP image block before
  the text; `ctx.session` is the MCP session a call came from, so each session can keep a camera of its own.
- **Pointing** (V3): the endpoint also answers `selection()`, `move(request)` (`view.apply`, `view.fit`, `view.home`
  with `target`), `pick(request)` and `highlight(refs, note, revision)`. With `through: true`, `pick` adds an `under`
  list per pixel or ray of bodies, faces, edges and corners, including hidden bodies, subject to the picture's cut.
  Implement the optional `select(id, params, edges, revision?)` to let `select.set` and the rules set the selection.
  The `edges` callback reads `inspect.edges` by body name. Without `select`, `select.*` returns `Unavailable`.
  An endpoint can refuse a request with `ViewRefused` (a code and a recovery).
  An endpoint with `watch()` lets every change's reply carry `userView`. Two wrappers go around the surface's tools:
  `withSelection(endpoint)` adds the current selection to replies and answers `read`'s `selection.get`, and
  `withUserView(endpoint)` adds `userView`. `viewResources(endpoint)` gives `nuocad://selection`. `labels` takes
  `LABEL_KINDS`, at most `MAX_LABELS` a picture.
- **Changes for one picture:** a render request may carry `shown` (`isolate`, `hide`, `opacity`, `section`, `rest`,
  `all`, `style`, `reference`, `paint`) and `transparent`. Omit `shown.section` to use the current cut, pass `false`
  for an uncut view, or supply a saved section's name, a plane such as `{plane: "XZ"}` or a list of planes. Pixel picks
  follow the picture's cut. When `shown.paint` carries entries with `means`, the reply (`RenderAnswer`) includes their
  `legend` (`{color, means}[]`). An endpoint of your own draws the requested view or refuses the request with
  `ViewRefused`.
- **Pictures without a browser** (V4): `headlessViewEndpoint(design)` from `nuocad/mcp/server` is an endpoint over a
  runtime with no tab, `design` answering its snapshot (`ctx.request({kind: "snapshot"})`). Its `image` option
  gives the images of imported materials (PNG and JPEG; WebP and AVIF show in the app only); without it they are plain
  colours:

  ```ts
  const endpoint = headlessViewEndpoint(design, {
    image: async (asset, image) => {
      const r = await ctx.request({ kind: "asset.image", name: asset, image });
      return r.kind === "asset.image" && r.ok ? r.bytes : null;
    },
  });
  ```

  It draws in software
  (`renderer: "software"`) from the same cameras, labels and picks as the tab, so a label or a pick lands where the
  tab's would. Each session has its own camera. Agents using the endpoint share a selection for the design, set with
  `select.set` or a rule and read with `selection.get`. The viewport source, `target: "user"` and the click settings
  (`select.mode`, `select.filter`, `select.dimensions_on_click`) need the app and return `Unavailable` here.
  What `highlight` lights shows in the live 3D view alone (next). `HEADLESS_VIEW_INSTRUCTIONS` are
  the view instructions for it. With `{liveView: false}` there is no such view, and `highlight` is refused too. With
  `headlessViewEndpoint(design, {unsaved})`, `unsaved()` answering whether the design
  has changes no file holds, the live 3D view and `show_design`'s reply say so. With `{drawn}`, a key that changes with
  what the design draws (`CadRuntime.drawnKey`), the live view's polls ask for no snapshot while it holds. `nuocad-mcp` on a design of its own, and
  `nuocad-bridge` while no tab is linked, serve `screenshot` and `view` this way.
- **A live 3D view in the chat** (V11): `viewTools(endpoint)` also gives `show_design` and `design_scene`, for clients
  that show MCP Apps (the extension `io.modelcontextprotocol/ui`). The agent calls `show_design`; the client frames
  `ui://nuocad/viewer.html` below the call, and that page reads the design with `design_scene`, a tool for the page alone
  (`_meta.ui.visibility: ["app"]`). An endpoint answers it with `scene(since, revision)`; one without it answers
  `Unavailable`. Imported materials draw in plain or mean colours per face rather than texture images. A server of your
  own adds `viewerResource()` from `nuocad/mcp/server` to its resources: the page with
  three.js inside, which needs no network. Any `ToolDef` or `ResourceDef` may carry `_meta`, listed as it is, the
  page's own tools too: a client keeps those from its model. If you hand a list to a model yourself, `modelTools(list)`
  leaves them out.
- **Asking the user** (V12): `userTools(endpoint)` gives the `user` tool, for a host with a person at the design. Its
  `UserEndpoint` shows a request (`ask`), answers how it stands (`answer`, `withdraw`), and holds the feed of what the user
  did (`events`); it refuses with `UserRefused`. `userTools(null)` lists the tool and answers `Unavailable`.
  `userResources(endpoint)` gives the feed as `nuocad://user/events`, `withUserAnswer(endpoint)` says on other replies
  that an answer waits, and `USER_INSTRUCTIONS` tell an agent when to ask.
- **Picking commands:** `commands` takes ids and prefixes ending in `*`. Outside them `read` and `execute` refuse an
  id as unknown, naming the nearest inside; `list_commands` and `describe_command` do not show it; `amend` and
  `retract` refuse a step of such a command, and `resolve` a conflict of one.
- **One context per runtime:** build `toolContext` once and keep it; over a `CadRuntime` in process it opens a session
  of its own, which `ctx.dispose()` ends.
- **Changing a tool:** `prefix`, and `override` per tool: `name`, `title`, `description` (a string, or a function of
  the default one) and `annotations`, which may only get stricter: an override that marks `execute` read-only throws.
  A handler is never replaced: wrap it, or exclude the tool and define one of your own under its name.
- **A tool of your own:** `defineTool({name, description, inputSchema, annotations, handler})`. Its handler gets the
  same context: `ctx.read`, `ctx.execute(id, params, ctx.meta(intent))` (the revision the context saw last and a fresh
  operationId), `ctx.state`, `ctx.commands`, `ctx.describe`.
- **Server instructions:** `defaultInstructions({prefix, override})` is NuoCAD's text; extend or replace it.

- **Resources and prompts:** `nuocadResources()` gives the design's state (`nuocad://design/state`), its log
  (`nuocad://design/log`) and the command list (`nuocad://commands`; give it the `commands`, `files` and `external`
  you gave `nuocadTools` and it lists what the tools run); a client that subscribes is told when another client of the
  runtime changes the design. `defineResource({uri | uriTemplate, name, mimeType, read})` adds one of yours (a
  template's `{name}` segments reach `read`, each one segment decoded: a `/` in it matches nothing),
  `definePrompt({name, arguments, render})` a prompt; NuoCAD ships none.

`describe_command` answers every command in full: a sentence, its params as JSON Schema (types, units, defaults, which
are required and which go together) and the forms it takes and refuses, and its result where that is described: `result` is
null for most commands implemented by hand. `registered: true` says the params are the schema that checks the call, as an
extension's commands' are. `registered: false` says the command is still implemented by hand (stage 2 of the
agent-interface plan moves these into the registry): its schema is written beside the code that checks the call, tests
hold the two together, and the runtime's `check` tests the param names only.

## Extensions: commands of your own

An embedding app adds commands or file-format importers to the runtime it serves (steps E2 and E10 of
[the extensions plan](plans/2026-11-18-extensions-mesh-assemblies.md)): an `ExtensionDef` has a reverse-domain `id`, a
semantic `version`, and at least one of `commands` (each `<extension id>/<name>`, defined with `defineCommand` and the
schema builder of `nuocad/sdk`, as NuoCAD defines its own) or `importers` (`FileImporter`, `ImportError`, `GlbScene`
and the image/material helpers exported by `nuocad/sdk`: `decodeImage`, `decodeModelImage`, `resizeImage`, `encodePng`,
`imageMime`, `beyondAFan`, `linearHex`, `linearOf`, `srgbByte`, `texturesOf`, `errorText`). Both `commands` and
`importers` are optional on `ExtensionDef` as long as at least one is non-empty. Register the extension in the process
the runtime runs in (the worker, before `serveRuntime`), so the first document can use it:

```ts
// cad.worker.ts
import { BUILDER_RESULT, defineCommand, length, object, text, number } from "nuocad/sdk";
import { registerExtension, serveRuntime } from "nuocad/worker";

const plate = defineCommand({
  id: "my.parts/plate", effects: "mutating", summary: "A plate from its width, depth and thickness.",
  params: object({ width: length(), depth: length(), thickness: length() }), result: BUILDER_RESULT, // the mutation's reply
  build: (v) => [ // NuoCAD steps under stable local names; the same values give the same list
    { local: "sketch", command: "sketch.create", params: { plane: "XY" } },
    { local: "outline", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [v.width, v.depth] } },
    { local: "finish", command: "sketch.finish", params: {} },
    { local: "body", command: "solid.extrude", params: { distance: v.thickness, name: "Plate" } },
  ],
});
const area = defineCommand({ id: "my.parts/area", effects: "read-only", summary: "A plate's area.", params: object({ step: text() }),
  result: object({ area_mm2: number() }), read: (p, doc) => {
    const v = doc.folded.steps.find((s) => s.stepId === p.step)?.params; // the step's values, as amended
    return v ? { ok: true, value: { area_mm2: (v.width as number) * (v.depth as number) } } : { ok: false, error: notAPlate(p.step) };
  } });
const analyse = defineCommand({ id: "my.parts/analyse", effects: "external", summary: "An analysis the host runs.", params: object({ step: text() }), result: object({}) });

registerExtension({ id: "my.parts", version: "1.0.0", commands: [plate, area, analyse] });
void serveRuntime();
```

- **A step** (`mutating`, with `build`): `execute` lands each generated step as an ordinary step owned by it, then the
  step itself, as one change (one undo; a generated step refused or not built lands nothing). An `amend` of its values
  rebuilds by difference by local name (a changed step amended in place, keeping its id, a new one landed, a vanished
  one retracted) and reports `changed.values`, JSON Pointers into the values. The steps it owns are locked: amend its
  values instead. Opening a design never runs a builder. A builder's second argument (`BuildContext`) holds the step's
  id and the steps on the path before it (their params, as amended), never its own steps or later ones, so what it
  generated never feeds back into a rebuild. Since step P1 of the extensions plan (2026-12-20) every number in a
  step's values may also be an expression over the design's parameters (`"t"`, `"w / 2"`; `describe_command` says
  so): the log keeps the text, `build` gets the numbers it comes to, and a parameter change rebuilds the step when
  they move (the change's `regenerated`). A read that looks up another step's values in `doc.folded` sees them as
  written, the text included.
- **A read** (`read-only`, with `read`) answers through `read`. **An external command** has schemas only: the host's
  handler runs it through the `external` tool, after the runtime checked its params.
- **A file format** (`importers`, 2026-12-28): an extension teaches Insert Mesh and the MCP server a format NuoCAD
  does not read, as the Blender extension that comes with NuoCAD does (`src/extensions/blender/`):

  ```ts
  registerExtension({ id: "my.formats", version: "1.0.0", importers: [{
    format: "off", title: "Object File Format", extensions: [".off"],
    sniff: (bytes) => bytes[0] === 0x4f && bytes[1] === 0x46 && bytes[2] === 0x46, // "OFF"
    convert: async ({ bytes, file }) => ({ model: readOff(bytes), warnings: [] }), // file("wood.png"): a file beside it
  }] });
  ```

  Each importer's `format` is a lower-case id of 1 to 16 letters and digits starting with a letter (`a`–`z`, `0`–`9`),
  its `title` is non-empty, and `extensions` is a non-empty list of lower-case extensions with their leading dot (1 to
  8 letters or digits after the dot). Registering a format id that is already taken throws; the bundled Blender
  extension (`com.nuocad.blender`) already takes `blend`. `model` is a `GlbScene` (meshes, materials, images, nodes;
  metres, Y up, as glTF has them; images must be PNG, JPEG, WebP or AVIF, with WebP and AVIF shown in the app only) or
  a finished `.glb`'s bytes. The file is converted once, as it is inserted, and the design keeps the `.glb`, so it opens
  without the extension. `missing` names companion files that were not given: the app asks for their folder ("Add from
  Folder…"), and the MCP server looks at the path the model names relative to its folder (`../` allowed), else by file
  name beside it or in a `textures/` subfolder, always inside the served directory. Throw an `ImportError` with the
  reason for a file that cannot be read, and as its second argument the files it cannot be read without.
- A command registered after clients connected reaches them: the runtime pushes the new count and an MCP server sends
  `tools/list_changed`. A design file holding an extension's steps opens only where that extension is registered.

## An MCP server of your own (`nuocad/mcp/server`)

Install the optional peer `@modelcontextprotocol/sdk` beside NuoCAD's (Node only). `createServer` binds a tool list,
resources and prompts to the SDK's server, under the host's name and version, over one context:

```ts
import http from "node:http";
import { RuntimeClient } from "nuocad";
import { defaultInstructions, defineResource, nuocadResources, nuocadTools, toolContext } from "nuocad/mcp";
import { createServer, serveStdio, streamableHttpHandler } from "nuocad/mcp/server";

const ctx = toolContext(new RuntimeClient(port)); // the window's worker, over a MessagePort; or a CadRuntime in process
const pick = { commands: ["sketch.*", "solid.*", "inspect.*"] }; // for the tools and nuocad://commands alike
const options = {
  name: "my-app",
  version: "1.0.0",
  context: ctx,
  instructions: `${defaultInstructions()}\nNotes of my app.`,
  tools: nuocadTools(pick),
  resources: [...nuocadResources(pick), defineResource({ uriTemplate: "my-app://parts/{name}", name: "parts", read: readPart })],
};

await serveStdio(options); // a client that starts a command
// or Streamable HTTP on a port of your own, bound to loopback: a session and a server per client, one design
http.createServer(streamableHttpHandler(options)).listen(8765, "127.0.0.1");
```

- `createServer(options)` answers an SDK `Server` for any transport (`server.connect(transport)`). It tells a client
  the tool list changed when the runtime registers a command, and a subscribed resource changed when another client
  of the runtime changed the design. Each tool call receives the calling client's session id on `ToolContext.session`
  when the transport sets one (as `streamableHttpHandler` does per client), so tools that keep state per client
  (cameras, `user` requests) do not share it across sessions.
- `streamableHttpHandler(options)` refuses a request whose Host or Origin names anything but `localhost`, `127.0.0.1`
  or `[::1]` (DNS rebinding: a web page must not drive the user's CAD through their browser); `allowedHosts` changes
  the list, `false` turns the check off behind a proxy that checks. A session ends with the client's DELETE (the SDK
  client's `terminateSession()`), or when `maxSessions` (64) pushes it out; `handler.close()` ends them all.
- **`nuocad-mcp`** is the default assembly: `nuocad-mcp [design.nuocad | project-dir | log.jsonl | design.sc] [--commands sketch.*,inspect.*]
  [--tools read,execute,…] [--headless] [--no-fetch] [--version]`. It opens the file or unpacked project directory in a
  headless runtime (without one it starts an empty design, subject to auto mode below) and
  serves NuoCAD's tools and resources over stdio, with the `file` tool. `file.save` writes back or takes another
  path. A bare `.jsonl` log cannot hold assets. Use a `.nuocad` file or a project directory for those.
  A solidcraft design (`.sc`, `.solidcraft` or bare JSON) is converted into a new design, with what was left out and
  what came out different on stderr, and `file.save` then needs a path. `doc.open` of one answers both lists in
  `converted`. A host of its own sends the runtime `design.convert` with the file's bytes and gets a log, its assets,
  the report and `over`, the design that was open as the conversion began. It passes all but the report on in an `open`
  request, which is refused with `Conflict` if that design has changed since. `design.converting` messages say how far a
  conversion is.
  Use `format: "directory"` to create a folder or save into a nonempty folder without a project. Empty folders
  and existing project folders are recognized automatically. A file such as another program's `manifest.json`
  blocks the save even with that option. A save never replaces another
  design, or one that another program changed since it was opened or saved here: it answers `Conflict` and writes nothing,
  until the call says `overwrite: true`. A host that reads the design file itself passes `nodeFileHandlers` what the file
  held then (`contents: designContents(file)`, taken ahead of reading it). The server can write sibling exports
  (`also_export`) alongside the design. `doc.open` opens another design.
  The commands `file.save_mesh`, `sketch.export_dxf` and `file.export_step` write an export to a `path`, all only inside the design file's directory
  (else the working directory). A `canvas.insert`, `file.insert_step` or `file.insert_mesh` may name an image, a STEP
  file or a mesh file by its path in that directory too (`nodeImageReader`, `nodeStepReader`, `nodeMeshReader`): the
  server puts its bytes in the design's assets, and names an import after its file when the call gives no `name`. A model
  of another format (`.blend`, a glTF in several files, a `.zip`) is converted first; the files it names are looked for
  at the path the model gives relative to its folder (`../` allowed), else by file name beside it or in a `textures/`
  subfolder, always inside the served directory (the `beside` that `nodeMeshReader` answers with a file). A side
  of `inspect.compare_designs` may name another design by its path there (`nodeDesignReader`, given to `nuocadTools` as
  `designFiles`): it is read for that one comparison and never kept in the design; `component.paste_from_design`,
  `file.revert_saved`, `timeline.compare_saved` and `timeline.use_rebuilt` read design files through the same host
  options (`designFiles`, `ownDesign`), and `file.save` with `results` writes `results.json` into the design file.
  `component.insert_design`
  and `component.replace_with_link` take a design file by its path and link it, `component.extract` writes one or several
  files (all or none),
  `component.edit_in_place` writes a linked design's file or a new file (`nodeDesignWriter`), `inspect.where_used`
  scans a folder for designs that link the current one (`nodeWhereUsed`), and
  `file.package` is written to a `path` as the exports are. STEP
  files read by path default to linked (`link: false` opts out, and amending an unlinked import keeps it unlinked
  unless `link` is enabled), recording a path relative to the open design file's folder (updated via `onFile` on
  `doc.open`, `doc.open_link` and `file.save`), with `component.links`, `component.update_links`, `component.relink` and
  `component.break_link` served through the `read`, `file` and `execute` tools (`nodeLinkFiles`, `linkHandlers`). The
  read `file.stl_to_step` takes its `input` STL the same way, for the read only (the asset goes again after it, but an
  STL the design held before stays), and names the STEP product after the file. With `screenshot`, `view` and
  `show_design`, pictures are drawn in software ("Pictures without a
  browser" above); `--tools` names those three as well (`design_scene` goes with `show_design`). It needs the optional peer `@modelcontextprotocol/sdk` too: without it, it prints the
  `npm install` line and exits 1. For Claude Code: `claude mcp add nuocad -- npx nuocad-mcp design.nuocad`.

  The `file` tool also serves `doc.link` and `doc.open_link` as described above. Save any work you want to keep
  before opening a link. If the open design changes while the server fetches a file, it returns `Conflict` and
  keeps the changed design. `--no-fetch` disables the server's own downloads. In auto mode a linked browser tab
  can still fetch a file itself. Use `nuocad-mcp --headless --no-fetch` to prevent both.

  With no design file, `--commands`, `--tools` or `--headless` it runs in **auto mode** (`src/mcp/auto.ts`): when a
  NuoCAD tab is linked to the running `nuocad-bridge` (its port in `bridge-current.port` and the client credential in
  `bridge-mcp-token`, beside the bridge's state file), it relays to that tab; otherwise it starts on an empty design of
  its own and moves to a tab that links later, while it did no design work there (no change that may have landed, no
  `file` call; after that it stays and says so once). Before it sends the credential, it asks `/v1/health` who listens
  at that port, as a bridge that crashed leaves the file behind. The move sends `tools/list_changed`; the names stay the same (the
  headless list carries `ui`, `user`, `pending`, `cancel` and `running` too). Once in the tab it stays there: when the bridge
  restarts or drops its session, the call that found it gone answers `Unavailable` (side effects unknown) and a new
  bridge session opens once a tab is linked again, never a design of its own. It exits when the client closes its
  stdin or sends SIGTERM. `--headless` turns auto mode off: with no design file it serves an empty design of its own
  and never moves. For Claude Code: `claude mcp add nuocad -- npx nuocad-mcp`.

  In auto mode it speaks MCP protocol revision 2026-07-28 beside the older ones, and offers the **MCP Events** extension:
  a client subscribes to what the user does in the linked tab (`selection.changed`, `parameter.changed`,
  `design.changed`, `design.opened`, `request.answered`). The part of the MCP SDK's v2 this takes is bundled in the
  command. `nuocad-mcp design.nuocad` and `--headless` have no user to hear, and offer none.

## Building and checking the package

- `bun run build:lib`: `vite.lib.config.ts` builds the entries and the `nuocad-mcp` and `nuocad-bridge` commands into
  `dist/lib` with every dependency and peer left as an import, except for the live 3D view's page (which has three.js
  inside) and `nuocad-mcp` (which bundles `@modelcontextprotocol/server`, SDK v2, a devDependency aliased to its Node
  shims, for MCP Events); `tsconfig.lib.json` emits the declarations into `dist/types`. `npm pack` runs it (`prepack`).
  The app builds into `dist/app`.
- `scripts/package-check.sh` (network): packs the tarball and refuses one that carries sources, tests, other `.wasm` files
  than its two or a source map embedding its sources, installs it into a fresh npm project with only Node, builds the plate of
  `tests/sessions/plate.nuocad` there and checks its volume, builds a box through `nuocad/mcp`, checks that
  `nuocad-mcp --version` and `nuocad-bridge --version` say the `VERSION` file's version, measures the plate,
  takes a labelled screenshot of it (drawn in software) and reads the live 3D view's page through `nuocad-mcp` with an
  MCP client, checks that `nuocad-mcp` answers `events/list` over protocol revision 2026-07-28 (verifying the bundled
  SDK v2), and type-checks the host and viewer examples under `moduleResolution` bundler and nodenext.
  It renders `DesignViewer` to static HTML without three, React Three Fiber, the CAD kernel or the sketch solver,
  then bundles a host page with the viewer and editor in Vite, checking both `.wasm` files are emitted.
  CI runs it for every version (`.github/workflows/package.yml`), and a manual run of `release.yml` checks the
  package of a branch without publishing (as long as the branch's kernel module is already published);
  `scripts/test.sh` does not run it, since it needs the network.
  `tests/library.test.ts` type-checks the script's host offline in the normal check lane and lists the packages the
  declarations may read.
  The relative imports that remain in those declarations carry their `.js` extension, which `nodenext` requires.

## Versions

The `VERSION` file at the repository's root holds the version, `package.json` repeats it, and its release's tag is `vX.Y.Z`;
every merged pull request is a version (`docs/release.md` in the repository). The package
is `private`, so `npm publish` refuses: releases are tarballs, and a registry (GitHub Packages)
follows when one is wanted. Until 1.0 a minor version may break the surface above; the CHANGELOG says how.
