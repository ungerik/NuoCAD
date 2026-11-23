# NuoCAD as a library

NuoCAD ships as a built npm package, `nuocad`, beside the app. An embedding app (Wingwright Studio first) installs it
pinned to a version and never compiles it: the tarball holds JavaScript and type declarations and installs with npm
under Node, without bun or TypeScript 7. This is step E1 of
[the extensions plan](plans/2026-11-18-extensions-mesh-assemblies.md) (the packaging step); the step registry and the
extension SDK (E2, E3) widen the surface below.

## Install

No version is tagged until the repository is public (owner, 2026-11-22). From then on each release tag `vX.Y.Z`
attaches `nuocad-X.Y.Z.tgz` to its GitHub release (`.github/workflows/release.yml`):

```
npm install https://github.com/ungerik/nuocad/releases/download/vX.Y.Z/nuocad-X.Y.Z.tgz
```

Until then a host installs a tarball packed from a checkout: `npm pack` in the repository (it builds first), then
`npm install ./nuocad-X.Y.Z.tgz` in the host.

OCCT, planegcs, React and three are **peer dependencies**: the host installs them, and NuoCAD uses the host's copy, so
the 23 MB OCCT WebAssembly loads once. The two `.wasm` files come with those peers, and the host's bundler emits them.
Keep each shared package at the same range in both `package.json` files. A host that only runs the core (a server, a
script) installs `replicad`, `replicad-opencascadejs` and `@salusoft89/planegcs`; React, react-dom,
`@react-three/fiber` and three are optional peers that only `nuocad/ui` needs.

## Entries

| Entry | What | Loads a DOM? |
|---|---|---|
| `nuocad` | The CAD runtime: `loadCadRuntime`, `CadRuntime` (one request/response protocol), `PilotCadOps` (the operations, called directly), `RuntimeClient` and `Transport` (the UI's end), the log file (`parseLog`, `serializeLog`) and the project zip (`readProject`, `writeProject`, `readDesignFile`) | no |
| `nuocad/sdk` | Types only: the protocol (`Request`, `Response`, `Snapshot`, `OpCall`), results and errors, and `Tessellation` (a body's triangles: `DisplayTessellation` or `PrintTessellation`; a snapshot's `meshes` carry the display kind) | no |
| `nuocad/worker` | `serveRuntime`: serves a runtime from the host's Web Worker | no (a worker) |
| `nuocad/ui` | `mountNuoCAD`: the app in an element of the host's page, with the options `runtime`, `theme` (`"dark"`, the default, or `"light"`; the user's choice in Preferences wins) and `preferences` (where the user's settings are kept, below) | yes |
| `nuocad/ui/style.css` | The app's stylesheet | — |

The three entries without a DOM import nothing of the app (`tests/library.test.ts` checks it).

## Headless: Node, Bun, a server

```ts
import fs from "node:fs";
import { loadCadRuntime, readProject } from "nuocad";

const read = readProject(new Uint8Array(fs.readFileSync("plate.nuocad")));
if (!read.ok) throw new Error(read.error.what);
const runtime = await loadCadRuntime(); // under Node each package finds its own .wasm
runtime.handle({ kind: "open", log: read.project.log });
const measured = runtime.handle({ kind: "measure" });
```

`handle` answers every request with a value and never throws. `runtime.ops` is the open document's `PilotCadOps`, for
calling operations as the tests and an agent do (each mutation takes `Meta`: intent, expected revision, operation id).
OCCT and planegcs load once per process; several runtimes share them and keep their documents apart.

## In a browser host

The host writes a worker module, so its own bundler emits the two `.wasm` files and passes their URLs (Vite shown):

```ts
// cad.worker.ts
import occt from "replicad-opencascadejs/wasm?url";
import planegcs from "@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm?url";
import { serveRuntime } from "nuocad/worker";

void serveRuntime({ occt, planegcs });
```

```ts
// main.ts
import { mountNuoCAD } from "nuocad/ui";
import "nuocad/ui/style.css";

const runtime = new Worker(new URL("./cad.worker.ts", import.meta.url), { type: "module" });
const app = mountNuoCAD(document.getElementById("root")!, { runtime });
await app.ready; // the runtime answered its first snapshot, or the app shows why it did not start
```

Vite: set `worker.format: "es"` and add `nuocad`, `replicad-opencascadejs` and `@salusoft89/planegcs` to
`optimizeDeps.exclude`; pre-bundling moves the files their `new URL(…, import.meta.url)` points at. (The app's
project-reading worker reads on the page when its file is not found, so Open still works, only on the main thread.)

The MCP support is not built yet. It will ship as two more entries a host picks tools from, changes and extends
(`nuocad/mcp`, the tools without the MCP SDK; `nuocad/mcp/server`, a server over them) and a `nuocad-mcp` command:
[the MCP library plan](plans/2026-11-22-mcp-library.md).

Today the app fills the page: its stylesheet sizes `html`, `body` and `#root`, and one NuoCAD is mounted per page (its
state is one store; `mountNuoCAD` throws while another is mounted). It mounts again only on the runtime it was first
mounted on (it throws for another), since the store holds that runtime's design; a host that replaces its worker
reloads the page. Unmount puts the page root's theme properties and `data-theme` back as they were and leaves the
runtime running: the host owns it and terminates its worker itself. NuoCAD's viewport and tools as components in a
host's own shell are step E8 of the extensions plan; the theme seam a NuoCAD-shell host needs comes with E7.

The user's settings (Preferences, and the voice note keys) are kept in the page's `localStorage` under keys that start
with `nuocad.` (`nuocad.prefs`, `nuocad.voice`), so they sit beside the host's own keys. A host may keep them
elsewhere through the `preferences` option (`PrefsOptions`; `nuocad/ui` exports it with `PrefsStorage` and `Prefs`):
`storage`, an object with the Web Storage shape (`getItem`, `setItem`, and an optional `subscribe(key, listener)`
through which it reports another tab's writes), or `null` to keep them only for the page's life; `key`, the key in
place of `nuocad.prefs` (the voice note keys stay under `nuocad.voice` in that storage); and `defaults`, a partial
`Prefs` for the settings the user has not chosen. A change is written at once, and only the settings the user chose are written, so defaults you change
in a later release still reach every setting a user left alone. NuoCAD's own storage hears other tabs through the
browser's `storage` event; `unmount()` stops listening, to that and to your storage's `subscribe`.

```ts
mountNuoCAD(el, { runtime, preferences: { key: "myapp:nuocad", defaults: { length_decimals: 3 } } });
```

## Building and checking the package

- `bun run build:lib`: `vite.lib.config.ts` builds the four entries into `dist/lib` with every dependency and peer
  left as an import; `tsconfig.lib.json` emits the declarations into `dist/types`. `npm pack` runs it (`prepack`).
  The app builds into `dist/app`.
- `scripts/package-check.sh` (network): packs the tarball and refuses one that carries sources, tests, `.wasm` files
  or a source map embedding its sources, installs it into a fresh npm project with only Node, builds the plate of
  `tests/sessions/plate.nuocad` there and checks its volume, type-checks a host against the declarations under
  `moduleResolution` bundler and nodenext, and bundles a host page with Vite, checking both `.wasm` files are emitted.
  The release workflow runs it on every tag, and a manual run of that workflow (`workflow_dispatch`) checks the
  package of a branch without publishing; `scripts/test.sh` does not run it, since it needs the network.

## Versions

`package.json`'s `version` is the package's version; a release tag `vX.Y.Z` must equal it (the workflow refuses
otherwise). The package is `private`, so `npm publish` refuses: releases are tarballs, and a registry (GitHub
Packages) follows when one is wanted. Until 1.0 a minor version may break the surface above; the CHANGELOG says how.
