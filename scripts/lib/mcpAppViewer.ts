// The live 3D view's HTML (docs/plans/2026-12-18-agent-views.md, step V11): src/mcp/app/viewer/ bundled with three.js
// into one self-contained HTML file, so it runs under an MCP host's sandbox with no network (the extension's default
// CSP) and needs nothing of a CDN. Two ways in:
//   - mcpAppViewer(), a Vite plugin: the virtual module `virtual:nuocad-mcp-viewer` exports the HTML as a string. The
//     package build, the desktop app's main process and vitest carry it, so dist/lib and dist/electron hold the HTML.
//   - buildViewerHtml(): the same build, called by src/mcp/app/viewerHtml.ts when NuoCAD runs from its sources under
//     bun (no Vite in between): it builds once per process, on the first read of the resource.
import fs from "node:fs";
import path from "node:path";
import { build, type Plugin, type Rolldown } from "vite";
import { parseVersion, VERSION_FILE } from "./viteVersion.js";

const VIEWER_MODULE = "virtual:nuocad-mcp-viewer";
const ROOT = path.resolve(import.meta.dirname, "../..");
const VIEWER_DIR = path.join(ROOT, "src/mcp/app/viewer");
/** three.js's licence, which asks to go with every copy: the page holds one, and the minifier drops its comments. */
const THREE_LICENSE = path.join(ROOT, "node_modules/three/LICENSE");

/** The page around the bundle: the script last in the body, which it fills. A `</script` inside the code is broken up
 *  so the HTML parser does not end the script there. `notice`: the licence of what is bundled, as a comment. */
function viewerPage(code: string, notice: string): string {
  return [
    "<!doctype html>",
    `<!--\n${notice.trim().replace(/--/g, "- -")}\n-->`,
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    "<title>NuoCAD · live 3D view</title>",
    "</head>",
    "<body>",
    `<script>${code.replace(/<\/(script)/gi, "<\\/$1").replace(/<!--/g, "<\\!--")}</script>`,
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

/** Builds the viewer: one IIFE, minified, three.js inlined, wrapped in its page. `onFile` is told each file it reads. */
export async function buildViewerHtml(onFile: (file: string) => void = () => {}): Promise<string> {
  // Read here, not by the bundler, but as much a part of the page.
  for (const f of [VERSION_FILE, THREE_LICENSE]) onFile(path.normalize(f));
  const version = parseVersion(fs.readFileSync(VERSION_FILE, "utf8"));
  const out = await build({
    configFile: false,
    root: ROOT,
    logLevel: "silent",
    publicDir: false,
    define: { __NUOCAD_VERSION__: JSON.stringify(version) },
    plugins: [{ name: "nuocad-viewer-files", load: (id) => void onFile(path.normalize(id)) }],
    build: {
      write: false,
      target: "es2022",
      minify: true,
      sourcemap: false,
      copyPublicDir: false,
      reportCompressedSize: false,
      lib: { entry: path.join(VIEWER_DIR, "main.ts"), formats: ["iife"], name: "NuoCADViewer", fileName: () => "viewer.js" },
    },
  });
  const results = (Array.isArray(out) ? out : [out]) as Rolldown.RolldownOutput[];
  const chunk = results.flatMap((r) => r.output).find((o): o is Rolldown.OutputChunk => o.type === "chunk" && o.isEntry);
  if (!chunk) throw new Error("the 3D viewer's build gave no script");
  return viewerPage(chunk.code, `This page contains three.js (https://threejs.org).\n\n${fs.readFileSync(THREE_LICENSE, "utf8")}`);
}

/** The Vite plugin of `virtual:nuocad-mcp-viewer`: the viewer's HTML, built once per build (again in a dev server when a
 *  file of the viewer changes). */
export function mcpAppViewer(): Plugin {
  const resolved = `\0${VIEWER_MODULE}`;
  let html: Promise<string> | null = null;
  /** What the page was built from, also by a build that failed. */
  const files = new Set<string>();
  return {
    name: "nuocad-mcp-app-viewer",
    resolveId(id) {
      return id === VIEWER_MODULE ? resolved : null;
    },
    async load(id) {
      if (id !== resolved) return null;
      html ??= buildViewerHtml((f) => files.add(f)).catch((e: unknown) => ((html = null), Promise.reject(e)));
      try {
        return { code: `export default ${JSON.stringify(await html)};`, moduleType: "js" };
      } finally {
        for (const f of files) this.addWatchFile(f);
      }
    },
    watchChange(id) {
      if (files.has(path.normalize(id))) html = null;
    },
  };
}
