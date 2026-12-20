// `bun run electron:dev`: the desktop edition on the app's dev server (docs/plans/2026-12-20-electron-edition.md, EL1).
// Builds the main process and the preload, starts Vite's dev server (the browser app, hot reloading), and opens Electron
// on it (NUOCAD_DEV_URL, which only an unpackaged app follows). Closing the app stops the dev server; Ctrl+C stops both.
import { spawn } from "node:child_process";
import { createServer, build } from "vite";

await build({ configFile: "vite.electron.config.ts", logLevel: "warn" });
await build({ configFile: "vite.electron.config.ts", mode: "preload", logLevel: "warn" });
const server = await createServer({ configFile: "vite.config.ts" });
await server.listen();
const url = server.resolvedUrls?.local[0];
if (!url) {
  console.error("the dev server gave no local address");
  await server.close();
  process.exit(1);
}
console.log(`dev server: ${url}`);
const electron = spawn("node_modules/.bin/electron", ["dist/electron/main.js"], { stdio: "inherit", env: { ...process.env, NUOCAD_DEV_URL: url } });
const stop = async (code: number) => {
  await server.close();
  process.exit(code);
};
electron.on("exit", (code) => void stop(code ?? 0));
for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, () => electron.kill(s));
