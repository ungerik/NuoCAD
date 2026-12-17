// The NuoCAD browser app (src/ui), a port of solidcraft's desktop UI (crates/ui-egui) to React. The CAD runtime runs
// in a module worker (src/runtime/worker.ts) that loads OCCT and planegcs as separately loaded WASM.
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

export default defineConfig({
  root: "src/ui",
  plugins: [react(), watchDemos],
  worker: { format: "es" },
  // The WASM packages locate their .wasm through the URLs the worker passes; pre-bundling would move them.
  optimizeDeps: { exclude: ["replicad-opencascadejs", "@salusoft89/planegcs"] },
  build: { outDir: "../../dist/app", emptyOutDir: true, target: "es2022" },
  server: { port: 5173, strictPort: false },
});
