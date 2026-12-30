#!/usr/bin/env bash
# Checks the built package as an embedding app gets it (docs/library.md): packs the tarball, installs it with npm into
# a fresh project that has only Node (no bun, no TypeScript 7), and there
#   1. opens tests/sessions/plate.nuocad through `nuocad` under Node and checks the plate's volume, builds a box
#      through the agent tools of `nuocad/mcp`, and measures the plate and takes a labelled screenshot of it through
#      the `nuocad-mcp` command with a client of the MCP SDK (an optional peer, installed with the others), which also
#      reads the live 3D view's page;
#   2. type-checks a host's code against the shipped declarations (moduleResolution bundler and nodenext);
#   3. renders the React viewer with no WebGL or kernel packages available;
#   4. bundles a host page with Vite: `nuocad/ui`, `nuocad/viewer`, the stylesheet, and a worker serving `nuocad/worker`,
#      and checks that the package's two .wasm files, the kernel's and the sketch solver's, were emitted once each;
#   5. does 1 (the plate) and 4 again on the kernel NuoCAD had before its own (`nuocad/replicad`), with the two packages it
#      needs installed for it: until then the project has neither.
# Needs the network (npm installs the tarball's dependencies and peers). The release workflow runs it on every tag and
# on a manual run (workflow_dispatch); scripts/test.sh does not. Exit 0 ok · 1 a check failed · 3 environment.
#
#   scripts/package-check.sh [--keep]     --keep leaves the temporary project for a look (its path is printed)
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/.." && pwd)
# shellcheck source=lib/errors.sh
. "$HERE/lib/errors.sh"
KEEP=no
[ "${1:-}" = "--keep" ] && KEEP=yes

need_tool node "brew install node (≥ 20)"
need_tool npm "brew install node (≥ 20; npm comes with it)"
need_tool bun "curl -fsSL https://bun.sh/install | bash (≥ 1.3)"
[ -d "$ROOT/node_modules" ] || fail E_PREREQ "run: bun install --frozen-lockfile (network, once)" "node_modules"

WORK=$(mktemp -d "${TMPDIR:-/tmp}/nuocad-package-check.XXXXXX")
cleanup() { if [ "$KEEP" = yes ]; then echo "kept: $WORK" >&2; else rm -rf "$WORK"; fi; }
trap cleanup EXIT

step() { printf '· %s\n' "$*" >&2; }

# The tarball: npm pack runs prepack (bun run build:lib) in the repository, as the release workflow does.
step "pack"
cd "$ROOT"
TARBALL=$(npm pack --silent --pack-destination "$WORK" | tail -1)
TARBALL="$WORK/$TARBALL"
LISTING=$(tar -tzf "$TARBALL")
for want in package/dist/lib/index.js package/dist/lib/ui.js package/dist/lib/viewer.js package/dist/types/lib/viewer.d.ts package/dist/lib/worker.js package/dist/lib/sdk.js \
  package/dist/lib/kernel.js package/dist/types/lib/kernel.d.ts package/dist/lib/replicad.js package/dist/types/lib/replicad.d.ts \
  package/dist/lib/nuocad-kernel.js package/dist/lib/nuocad-kernel.wasm package/dist/lib/nuocad-kernel.LICENCES.txt \
  package/dist/lib/sketch-solver.wasm package/dist/lib/sketch-solver.LICENCES.txt package/dist/lib/style.css package/dist/types/lib/index.d.ts package/LICENSE package/NOTICE \
  package/licenses/Apache-2.0.txt package/licenses/LGPL-2.1.txt package/licenses/OCCT-LGPL-exception.txt package/licenses/sources.txt \
  package/kernel/LICENSE-MIT package/kernel/LICENSE-APACHE package/kernel/NOTICE \
  package/CLA.md package/CONTRIBUTING.md; do
  # Not printf | grep -q: grep stops at the match, and pipefail then takes printf's SIGPIPE for a missing file.
  grep -qx "$want" <<<"$LISTING" || { echo "the tarball lacks $want" >&2; exit 1; }
done
if printf '%s\n' "$LISTING" | grep -vxE 'package/dist/lib/(nuocad-kernel|sketch-solver)\.wasm' | grep -E '^package/(src|tests|scripts|spec)/|\.wasm$' >&2; then
  echo "the tarball carries sources, tests or WebAssembly other than the kernel and the sketch solver (listed above)" >&2
  exit 1
fi
# The build writes no source maps (vite.lib.config.ts); one that embeds its sources would ship the TypeScript.
mkdir -p "$WORK/unpacked"
tar -xzf "$TARBALL" -C "$WORK/unpacked"
if grep -rlq '"sourcesContent"' --include='*.map' "$WORK/unpacked"; then
  echo "a source map in the tarball embeds its sources (sourcesContent)" >&2
  exit 1
fi

# The host: a fresh npm project with the tarball and the peers at the ranges package.json asks for.
step "install into a fresh npm project"
HOST="$WORK/host"
mkdir -p "$HOST/src"
# The peers whose names match $1, or with "!" before it those that do not, as npm takes them.
peers() { node -e 'const [, file, of] = process.argv, not = of.startsWith("!"), re = new RegExp(of.replace("!", "")); console.log(Object.entries(require(file).peerDependencies).filter(([k]) => re.test(k) !== not).map(([k, v]) => `${k}@${v}`).join(" "))' "$ROOT/package.json" "$1"; }
PEERS=$(peers '!^replicad') EARLIER=$(peers '^replicad')
cd "$HOST"
printf '{ "name": "nuocad-host", "private": true, "type": "module" }\n' >package.json
# shellcheck disable=SC2086  # PEERS is a list of package specs
npm install --silent --no-audit --no-fund "$TARBALL" $PEERS
[ ! -e node_modules/replicad ] || { echo "the package brings replicad, which only a host that chooses the earlier kernel needs" >&2; exit 1; }
# The host's bundler is its own: the repository's Vite version, installed into the host.
npm install --silent --no-audit --no-fund --save-dev \
  "@types/react@$(node -p 'require(process.argv[1]).version' "$ROOT/node_modules/@types/react/package.json")" \
  "vite@$(node -p 'require(process.argv[1]).version' "$ROOT/node_modules/vite/package.json")"

step "build the plate under Node"
cp "$ROOT/tests/sessions/plate.nuocad" "$HOST/plate.nuocad"
cat >"$HOST/plate.mjs" <<'EOF'
import fs from "node:fs";
import { serialize } from "node:v8";
import { loadCadRuntime, readProject } from "nuocad";

const read = readProject(new Uint8Array(fs.readFileSync("plate.nuocad")));
if (!read.ok) throw new Error(read.error.what);
const runtime = await loadCadRuntime();
const opened = runtime.handle({ kind: "open", log: read.project.log });
if (opened.kind !== "opened" || !opened.ok) throw new Error(`open: ${JSON.stringify(opened)}`);
fs.writeFileSync("plate.snapshot", serialize(runtime.handle({ kind: "snapshot" }).snapshot));
const measured = runtime.handle({ kind: "measure" });
if (measured.kind !== "measured" || !measured.ok) throw new Error(`measure: ${JSON.stringify(measured)}`);
const volume = measured.bodies[0]?.measures.volume_mm3 ?? NaN;
// tests/sessions/plate.golden.json, the last entry's Body1.
if (Math.abs(volume - 19585.398163397447) > 1e-6) throw new Error(`plate volume ${volume}`);
console.log(`plate: ${measured.bodies[0].name} ${volume.toFixed(3)} mm³`);
EOF
node plate.mjs

step "build a box through the agent tools (nuocad/mcp) under Node"
cat >"$HOST/tools.mjs" <<'EOF'
import { loadCadRuntime, registerExtension } from "nuocad";
import { callTool, nuocadTools, toolContext } from "nuocad/mcp";
import { defineCommand, length, object } from "nuocad/sdk";

const ctx = toolContext(await loadCadRuntime());
const tools = nuocadTools();
for (const [id, params] of [["sketch.create", { plane: "XY" }], ["sketch.rectangle.two_point", { p0: [0, 0], p1: [40, 30] }], ["sketch.finish", {}], ["solid.extrude", { distance: 20 }]]) {
  const r = await callTool(tools, "execute", { id, params, intent: id, expected_revision: ctx.revision }, ctx);
  if (r.isError) throw new Error(`${id}: ${r.text}`);
}
const m = await callTool(tools, "read", { id: "inspect.measure" }, ctx);
const volume = m.structured?.value?.bodies?.[0]?.measures.volume_mm3 ?? NaN;
if (Math.abs(volume - 24000) > 1e-6) throw new Error(`box volume ${volume}: ${m.text}`);
console.log(`tools: a box of ${volume.toFixed(3)} mm³`);

// An extension defined with nuocad/sdk and registered in this process, its step run through the same tools.
const plate = defineCommand({
  id: "check.parts/plate", effects: "mutating", summary: "A plate.", params: object({ size: length() }), result: object({}),
  build: (v) => [
    { local: "s", command: "sketch.create", params: { plane: "XY" } },
    { local: "r", command: "sketch.rectangle.two_point", params: { p0: [100, 0], p1: [100 + v.size, v.size] } },
    { local: "f", command: "sketch.finish", params: {} },
    { local: "b", command: "solid.extrude", params: { distance: 1, name: "Plate" } },
  ],
});
registerExtension({ id: "check.parts", version: "1.0.0", commands: [plate] });
const ext = await callTool(tools, "execute", { id: "check.parts/plate", params: { size: 10 }, intent: "a plate", expected_revision: ctx.revision }, ctx);
if (ext.isError) throw new Error(`extension step: ${ext.text}`);
console.log(`extension: ${Object.keys(ext.structured.generated).length} steps generated`);
EOF
node tools.mjs

step "the commands say the VERSION file's version"
for command in nuocad-mcp nuocad-bridge; do
  said=$("node_modules/.bin/$command" --version)
  [ "$said" = "$command $(cat "$ROOT/VERSION")" ] || { echo "$command --version says $said, VERSION $(cat "$ROOT/VERSION")" >&2; exit 1; }
done

step "serve the plate with the nuocad-mcp command and measure it through an MCP client"
cat >"$HOST/mcp-client.mjs" <<'EOF'
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const client = new Client({ name: "package-check", version: "0" });
await client.connect(new StdioClientTransport({ command: "node_modules/.bin/nuocad-mcp", args: ["plate.nuocad"], stderr: "inherit" }));
const { tools } = await client.listTools();
if (!tools.some((t) => t.name === "execute")) throw new Error(`tools: ${tools.map((t) => t.name).join(", ")}`);
const r = await client.callTool({ name: "read", arguments: { id: "inspect.measure" } });
const volume = r.structuredContent?.value?.bodies?.[0]?.measures.volume_mm3 ?? NaN;
if (Math.abs(volume - 19585.398163397447) > 1e-6) throw new Error(`plate volume ${volume}`);
// A picture drawn without a browser (agent views V4): the software renderer, its labels, a PNG image block.
const shot = await client.callTool({ name: "screenshot", arguments: { view: "iso", labels: "bodies", width: 320, height: 200 } });
const image = shot.content.find((c) => c.type === "image");
const labelled = shot.structuredContent?.labelled ?? [];
if (shot.isError || shot.structuredContent?.renderer !== "software" || !image || !labelled.some((l) => l.body === "Body1")) throw new Error(`screenshot: ${JSON.stringify(shot).slice(0, 400)}`);
// The live 3D view's page (agent views V11), built into the package: three.js is inside, so it is large.
const page = (await client.readResource({ uri: "ui://nuocad/viewer.html" })).contents[0]?.text ?? "";
if (page.length < 200000 || !page.includes("live 3D view")) throw new Error(`the live 3D view's page: ${page.slice(0, 200)}`);
console.log(`nuocad-mcp: ${tools.length} tools, the plate ${volume.toFixed(3)} mm³, a ${shot.structuredContent.width} × ${shot.structuredContent.height} picture labelling ${labelled.map((l) => l.label).join(", ")}`);
await client.close();
EOF
node mcp-client.mjs

step "serve a client of protocol revision 2026-07-28 with the built nuocad-mcp, the MCP Events extension with it"
cat >"$HOST/mcp-events.mjs" <<'EOF'
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const child = spawn("node_modules/.bin/nuocad-mcp", [], { stdio: ["pipe", "pipe", "inherit"], env: { ...process.env, XDG_CONFIG_HOME: process.cwd() } });
const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
const _meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "package-check", version: "0" }, "io.modelcontextprotocol/clientCapabilities": {} };
child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "events/list", params: { _meta } })}\n`);
const { value } = await lines.next();
const names = (JSON.parse(value ?? "{}").result?.events ?? []).map((e) => e.name);
if (!names.includes("selection.changed")) throw new Error(`events/list: ${value}`);
console.log(`nuocad-mcp: MCP events ${names.join(", ")}`);
child.stdin.end();
EOF
node mcp-events.mjs

step "run nuocad-mcp without its optional peer, the MCP SDK: it names the install instead of crashing"
mv node_modules/@modelcontextprotocol "$WORK/mcp-sdk-aside"
set +e
NO_SDK=$(node_modules/.bin/nuocad-mcp plate.nuocad 2>&1 </dev/null)
NO_SDK_EXIT=$?
set -e
mv "$WORK/mcp-sdk-aside" node_modules/@modelcontextprotocol
if [[ $NO_SDK_EXIT -ne 1 || $NO_SDK != *"npm install @modelcontextprotocol/sdk"* ]]; then
  printf 'nuocad-mcp without the SDK: exit %s, %s\n' "$NO_SDK_EXIT" "$NO_SDK" >&2
  exit 1
fi
echo "nuocad-mcp without the SDK: exit 1, names the install"

step "type-check a host against the declarations"
cat >"$HOST/src/host.ts" <<'EOF'
import { loadCadRuntime, type CadRuntime } from "nuocad";
import { loadKernel, type KernelInstance } from "nuocad/kernel";
import { initReplicadKernel } from "nuocad/replicad";
import type { Request, Response, Snapshot } from "nuocad/sdk";
import { mountNuoCAD, type MountOptions } from "nuocad/ui";
import { serveRuntime, type WasmLocations } from "nuocad/worker";
import { nuocadTools, toolContext, type Tool, type ToolContext } from "nuocad/mcp";
import { createServer, streamableHttpHandler, type HttpHandler } from "nuocad/mcp/server";

export const server = (ctx: ToolContext) => createServer({ name: "host", version: "1.0.0", context: ctx, tools: nuocadTools() });
export const http = (ctx: ToolContext): HttpHandler => streamableHttpHandler({ name: "host", version: "1.0.0", context: ctx, tools: nuocadTools() });

export const sketchTools: Tool[] = nuocadTools({ commands: ["sketch.*"], prefix: "cad_" });
export const context = (runtime: CadRuntime): ToolContext => toolContext(runtime);

export async function volumes(): Promise<(number | null)[]> {
  const runtime: CadRuntime = await loadCadRuntime();
  const request: Request = { kind: "measure" };
  const r: Response = runtime.handle(request);
  return r.kind === "measured" && r.ok ? r.bodies.map((b) => b.measures.volume_mm3) : [];
}
export const bodies = (s: Snapshot): string[] => s.bodies.map((b) => b.name);
export const serve = (wasm: WasmLocations): Promise<void> => serveRuntime(wasm);
export const kernel = (): Promise<KernelInstance> => loadKernel();
export const serveEarlier = (): Promise<void> => serveRuntime({}, { kernel: initReplicadKernel() });
export const mount = (el: HTMLElement, runtime: Worker): void => {
  const options: MountOptions = { runtime, theme: "light" };
  void mountNuoCAD(el, options).ready;
};
EOF
cat >"$HOST/src/viewer.ts" <<'EOF'
import type { Snapshot } from "nuocad/sdk";
import { createElement, createRef } from "react";
import { DesignViewer, type DesignViewerHandle, type DesignViewerProps } from "nuocad/viewer";

export const viewer = (snapshot: Snapshot) => {
  const props: DesignViewerProps = { snapshot, initialSettings: { visualStyle: 2 } };
  return createElement(DesignViewer, { ...props, ref: createRef<DesignViewerHandle>() });
};
EOF
for resolution in bundler nodenext; do
  module=$([ "$resolution" = nodenext ] && echo nodenext || echo esnext)
  cat >"$HOST/tsconfig.$resolution.json" <<EOF
{ "compilerOptions": { "target": "es2022", "module": "$module", "moduleResolution": "$resolution", "strict": true,
  "noEmit": true, "skipLibCheck": false, "lib": ["es2022", "dom"], "types": [] }, "files": ["src/host.ts", "src/viewer.ts"] }
EOF
  "$ROOT/node_modules/.bin/tsc" -p "$HOST/tsconfig.$resolution.json" || { echo "the declarations do not check under moduleResolution $resolution" >&2; exit 1; }
done

step "render a viewer in isolation without the editor or WebGL peers"
cat >"$HOST/viewer.mjs" <<'EOF'
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DesignViewer } from "nuocad/viewer";
import { readFileSync } from "node:fs";
import { deserialize } from "node:v8";

const snapshot = deserialize(readFileSync("plate.snapshot"));
const html = renderToStaticMarkup(createElement(DesignViewer, { snapshot }));
if (!html.includes("3D design viewer") || !html.includes("Display settings")) throw new Error(html);
EOF
mkdir "$WORK/viewer-aside"
mv node_modules/three node_modules/@react-three "$WORK/viewer-aside/"
node viewer.mjs
mv "$WORK/viewer-aside/"* node_modules/

step "bundle a host page with Vite"
cat >"$HOST/index.html" <<'EOF'
<!doctype html>
<html><body><div id="root"></div><script type="module" src="./src/main.js"></script></body></html>
EOF
cat >"$HOST/src/main.js" <<'EOF'
import { mountNuoCAD } from "nuocad/ui";
import { DesignViewer } from "nuocad/viewer";
window.DesignViewer = DesignViewer;
import "nuocad/ui/style.css";

const runtime = new Worker(new URL("./cad.worker.js", import.meta.url), { type: "module" });
mountNuoCAD(document.getElementById("root"), { runtime });
EOF
cat >"$HOST/src/cad.worker.js" <<'EOF'
import { serveRuntime } from "nuocad/worker";

void serveRuntime();
EOF
cat >"$HOST/vite.config.js" <<'EOF'
export default { worker: { format: "es" }, optimizeDeps: { exclude: ["nuocad", "replicad-opencascadejs"] } };
EOF
# Bundles the page and checks which .wasm files that emitted: `$1`, an extended regular expression for each, in order.
bundled() {
  rm -rf "$HOST/dist"
  npx --no-install vite build --logLevel error >/dev/null
  local got want
  got=$(find "$HOST/dist" -name '*.wasm' -exec basename {} \; | sed -E 's/-[A-Za-z0-9_-]{8}\.wasm$//' | sort | tr '\n' ' ')
  want="$1 "
  [ "$got" = "$want" ] || { echo "the host's bundle has the .wasm files ${got}and not $want" >&2; exit 1; }
}
bundled "nuocad-kernel sketch-solver"
ls "$HOST"/dist/assets/*.css >/dev/null 2>&1 || { echo "the host's bundle has no stylesheet" >&2; exit 1; }

step "the same with the kernel NuoCAD had before its own"
if NONE=$(NUOCAD_KERNEL=replicad node_modules/.bin/nuocad-mcp plate.nuocad 2>&1 </dev/null) || [[ $NONE != *"npm install replicad"* ]]; then
  printf 'nuocad-mcp on the earlier kernel, without its packages: %s\n' "$NONE" >&2
  exit 1
fi
# shellcheck disable=SC2086
npm install --silent --no-audit --no-fund $EARLIER
sed -e 's|^import fs.*|&\nimport { initReplicadKernel } from "nuocad/replicad";|' -e 's|loadCadRuntime()|loadCadRuntime({}, { kernel: initReplicadKernel() })|' plate.mjs >plate-earlier.mjs
grep -q 'kernel: initReplicadKernel()' plate-earlier.mjs
node plate-earlier.mjs
sed 's|^await client.connect(.*args: \["plate.nuocad"\]|&, env: { ...process.env, NUOCAD_KERNEL: "replicad" }|' mcp-client.mjs >mcp-client-earlier.mjs
grep -q 'NUOCAD_KERNEL: "replicad"' mcp-client-earlier.mjs
node mcp-client-earlier.mjs
cat >"$HOST/src/cad.worker.js" <<'EOF'
import occt from "replicad-opencascadejs/wasm?url";
import { initReplicadKernel } from "nuocad/replicad";
import { serveRuntime } from "nuocad/worker";

void serveRuntime({}, { kernel: initReplicadKernel({ locateFile: () => occt }) });
EOF
# The package still names its own kernel's file, so a bundler emits it, though this page never asks for it.
bundled "nuocad-kernel replicad_single sketch-solver"

echo "package check passed: $(basename "$TARBALL")" >&2
