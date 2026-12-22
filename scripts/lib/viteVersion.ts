// The VERSION file in a Vite build: src/version.ts imports it as text, which bun does by itself and Vite does not.
// Every Vite config and vitest's carries this plugin. A file that holds no plain version stops the build.
import fs from "node:fs";
import path from "node:path";
import type { Plugin } from "vite";

export const VERSION_FILE = path.resolve(import.meta.dirname, "../../VERSION");

/** The version in the text of a VERSION file: `X.Y.Z` on one line, as npm and the desktop app's updater read it. */
export function parseVersion(text: string): string {
  const version = text.trim();
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) throw new Error(`VERSION holds ${JSON.stringify(text)}, not a version X.Y.Z (without a v)`);
  return version;
}

export function versionFile(): Plugin {
  // Vite writes a path with forward slashes, on Windows too.
  const id = VERSION_FILE.replaceAll("\\", "/");
  return {
    name: "nuocad-version-file",
    enforce: "pre",
    load(asked) {
      if (asked.split("?")[0] !== id) return null;
      return { code: `export default ${JSON.stringify(parseVersion(fs.readFileSync(VERSION_FILE, "utf8")))};`, moduleType: "js" };
    },
  };
}
