// The NuoCAD browser app (src/ui), a port of solidcraft's desktop UI (crates/ui-egui) to React. The CAD runtime runs
// in a module worker (src/runtime/worker.ts) that loads OCCT and planegcs as separately loaded WASM.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/** The dev server watches its root (src/ui) only, so a demo recorded into demos/ while it runs never reached the
 *  gallery's import.meta.glob (src/ui/demoCatalog.ts) until a restart. Watching the folder sends the new file's event. */
const watchDemos: Plugin = {
  name: "nuocad-watch-demos",
  configureServer(server) {
    server.watcher.add(fileURLToPath(new URL("./demos", import.meta.url)));
  },
};

/** Where nuocad.com offers the source archives of licenses/sources.txt: the GitHub release whose tag carries that
 *  file's hash (scripts/lgpl-sources.sh tag computes the same, docs/deploy.md). */
export function lgplSources(sourcesTxt: string): string {
  const tag = `lgpl-sources-${createHash("sha256").update(sourcesTxt).digest("hex").slice(0, 12)}`;
  const names = sourcesTxt.split("\n").map(line => line.trim().split(/\s+/)[0]).filter(Boolean);
  const base = "https://github.com/ungerik/NuoCAD/releases";
  return [
    "Source archives (the libraries above, as nuocad.com ships them; a build with `bun run build:distribution`",
    "carries them in sources/ beside this file instead):",
    `${base}/tag/${tag}`,
    ...names.map(name => `  ${base}/download/${tag}/${name}.tar.gz`),
    "",
  ].join("\n");
}

// Keep the app's notices together so a static host needs only one licence link.
const licences: Plugin = {
  name: "nuocad-licences",
  apply: "build",
  generateBundle() {
    const files = ["LICENSE", "NOTICE", "licenses/LGPL-2.1.txt", "licenses/OCCT-LGPL-exception.txt",
      "licenses/sources.txt", "ATTRIBUTION.md"];
    const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");
    const source = [...files.map(read), lgplSources(read("licenses/sources.txt"))].join("\n\n");
    this.emitFile({ type: "asset", fileName: "licences.txt", source });
  },
  transformIndexHtml() {
    return [{ tag: "link", attrs: { rel: "license", href: "./licences.txt" }, injectTo: "head" }];
  },
};

export default defineConfig({
  root: "src/ui",
  plugins: [react(), watchDemos, licences],
  worker: { format: "es" },
  // The WASM packages locate their .wasm through the URLs the worker passes; pre-bundling would move them.
  optimizeDeps: { exclude: ["replicad-opencascadejs", "@salusoft89/planegcs"] },
  build: { outDir: "../../dist/app", emptyOutDir: true, target: "es2022" },
  server: { port: 5173, strictPort: false },
});
