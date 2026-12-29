// The package build (docs/library.md): the entries and the nuocad-mcp and nuocad-bridge commands of src/lib as ES modules in dist/lib, for an embedding app
// that installs NuoCAD built and never compiles it (docs/plans/2026-11-18-extensions-mesh-assemblies.md decision 22).
// Dependencies stay imports: the peers (React, three) are the host's single copy. The kernel module's and the sketch
// solver's .wasm files are in the package (viteWasmFiles.ts). Type declarations come from tsconfig.lib.json.
import path from "node:path";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, type Plugin } from "vite";
import pkg from "./package.json" with { type: "json" };
import { versionFile } from "./scripts/lib/viteVersion.js";
import { scopeCssToRoot } from "./src/ui/theme/cssScope.js";
import { mcpAppViewer } from "./scripts/lib/mcpAppViewer.js";
import { wasmFiles } from "./scripts/lib/viteWasmFiles.js";

/** Scopes every emitted rule in `nuocad/ui/style.css` (Tailwind `:root, :host` tokens, utilities, and component
 *  selectors) to `.nuocad-root` so importing the library stylesheet never mutates unrelated host DOM elements. */
const scopeNuocadCss: Plugin = {
  name: "nuocad-scope-css",
  enforce: "post",
  generateBundle(_options, bundle) {
    for (const [fileName, chunk] of Object.entries(bundle)) {
      if (chunk.type === "asset" && fileName.endsWith(".css")) {
        const text = typeof chunk.source === "string" ? chunk.source : Buffer.from(chunk.source).toString("utf8");
        chunk.source = scopeCssToRoot(text, ".nuocad-root", { trustedRootSelectors: true });
      }
    }
  },
};

// Node's own modules (the MCP server's transports) stay imports too.
const external = [...Object.keys(pkg.dependencies), ...Object.keys(pkg.peerDependencies), "node:"];

export default defineConfig({
  // Relative asset URLs (the UI's project worker, which reads and writes project files), resolved against the module that loads them in the host.
  base: "./",
  // mcpAppViewer: the live 3D view's HTML (three.js inlined) for nuocad-mcp and nuocad-bridge, which serve it.
  plugins: [versionFile(), wasmFiles("package"), mcpAppViewer(), tailwindcss(), react(), scopeNuocadCss],
  worker: { format: "es" },
  // nuocad-mcp bundles the MCP SDK's v2 (a devDependency, unlike v1), whose shims Vite would take for a browser's: that one
  // refuses to serve stdio.
  resolve: { alias: { "@modelcontextprotocol/server/_shims": path.resolve(import.meta.dirname, "node_modules/@modelcontextprotocol/server/dist/shimsNode.mjs") } },
  build: {
    outDir: "dist/lib",
    emptyOutDir: true,
    target: "es2022",
    minify: false,
    // No source maps: the tarball holds no TypeScript, so a map could only point at files a host does not have (Vite's
    // dev server warns about each). The JavaScript is not minified, so a host's stack traces stay readable.
    sourcemap: false,
    copyPublicDir: false,
    lib: {
      entry: {
        index: "src/lib/index.ts",
        sdk: "src/lib/sdk.ts",
        ui: "src/lib/ui.ts",
        viewer: "src/lib/viewer.ts",
        worker: "src/lib/worker.ts",
        kernel: "src/lib/kernel.ts",
        replicad: "src/lib/replicad.ts",
        mcp: "src/lib/mcp.ts",
        "mcp/server": "src/lib/mcp-server.ts",
        // package.json's bin, not an export: no declarations (tsconfig.lib.json leaves it out).
        "nuocad-mcp": "src/lib/nuocad-mcp.ts",
        // The compute bridge's command (docs/compute-bridge.md): a bin too.
        "nuocad-bridge": "src/lib/nuocad-bridge.ts",
      },
      formats: ["es"],
      cssFileName: "style",
    },
    rollupOptions: {
      // A subpath of a dependency (`three/examples/jsm/...`, `react-dom/client`) is external too.
      external: (id) => external.some((dep) => id === dep || id.startsWith(dep.endsWith(":") ? dep : `${dep}/`)),
    },
  },
});
