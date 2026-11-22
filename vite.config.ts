// The NuoCAD browser app (src/ui), a port of solidcraft's desktop UI (crates/ui-egui) to React. The CAD runtime runs
// in a module worker (src/runtime/worker.ts) that loads OCCT and planegcs as separately loaded WASM.
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  root: "src/ui",
  plugins: [react()],
  worker: { format: "es" },
  // The WASM packages locate their .wasm through the URLs the worker passes; pre-bundling would move them.
  optimizeDeps: { exclude: ["replicad-opencascadejs", "@salusoft89/planegcs"] },
  build: { outDir: "../../dist/app", emptyOutDir: true, target: "es2022" },
  server: { port: 5173, strictPort: false },
});
