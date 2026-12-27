// The desktop edition's main process and preload (src/electron/, docs/plans/2026-12-20-electron-edition.md), built
// into dist/electron beside the browser app in dist/app, which the main process serves to its window:
//
//   vite build --config vite.electron.config.ts               main.js, an ES module
//   vite build --config vite.electron.config.ts --mode preload   preload.cjs: a sandboxed preload is no module
//
// Electron and Node's own modules stay imports; everything else is bundled (electron-updater too, so the packaged app
// needs no node_modules).
//
// NUOCAD_GOOGLE_DESKTOP_SECRET, from the environment or .env.local, is the desktop client's secret at Google, which its
// sign-in needs (src/storage/signIn.ts): main.js gets it, the preload only whether there is one. A build without it
// offers a field for a Google Drive access token instead.
import { builtinModules } from "node:module";
import { defineConfig, loadEnv } from "vite";
import { versionFile } from "./scripts/lib/viteVersion.js";
import { mcpAppViewer } from "./scripts/lib/mcpAppViewer.js";

const external = ["electron", ...builtinModules, ...builtinModules.map((m) => `node:${m}`)];

export default defineConfig(({ mode }) => {
  const preload = mode === "preload";
  const googleSecret = loadEnv(mode, import.meta.dirname, "NUOCAD_")["NUOCAD_GOOGLE_DESKTOP_SECRET"]?.trim() ?? "";
  return {
    publicDir: false,
    define: preload ? { __GOOGLE_DRIVE_SIGN_IN__: String(googleSecret !== "") } : { __GOOGLE_DESKTOP_SECRET__: JSON.stringify(googleSecret) },
    // The main process's agent server serves the live 3D view's HTML (src/bridge/relay.ts).
    plugins: preload ? [versionFile()] : [versionFile(), mcpAppViewer()],
    build: {
      outDir: "dist/electron",
      // The main build runs first and empties the folder; the preload's then lands beside it.
      emptyOutDir: !preload,
      target: "es2022",
      minify: false,
      sourcemap: false,
      lib: {
        entry: preload ? "src/electron/preload.ts" : "src/electron/main.ts",
        formats: [preload ? "cjs" : "es"],
        fileName: () => (preload ? "preload.cjs" : "main.js"),
      },
      rollupOptions: {
        external,
        // The CommonJS packages bundled into the main process (electron-updater's) require Node's modules, which an ES
        // module has no `require` for: the bundle gets one.
        output: preload ? {} : { banner: 'import { createRequire as __nuocadRequire } from "node:module";\nconst require = __nuocadRequire(import.meta.url);' },
      },
    },
  };
});
