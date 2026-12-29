// The NuoCAD browser app (src/ui), a port of solidcraft's desktop UI (crates/ui-egui) to React. The CAD runtime runs
// in a module worker (src/runtime/worker.ts) that loads the kernel module and the sketch solver as separately loaded WASM.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, type Plugin } from "vite";
import { KERNEL_ID, WASM_LICENCES, wasmFiles } from "./scripts/lib/viteWasmFiles.js";
import { versionFile } from "./scripts/lib/viteVersion.js";
import { scopeCssToRoot } from "./src/ui/theme/cssScope.js";

/** Scopes every emitted CSS rule (including Tailwind `:root, :host` tokens, utilities, and component selectors) to
 *  `.nuocad-root` so semantic tokens resolve on `.nuocad-root` and compiled stylesheets never leak global classes. */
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

/** The dev server watches its root (src/ui) only, so a demo recorded into demos/ while it runs never reached the
 *  gallery's import.meta.glob (src/ui/demoCatalog.ts) until a restart. Watching the folder sends the new file's event. */
const watchDemos: Plugin = {
  name: "nuocad-watch-demos",
  configureServer(server) {
    server.watcher.add(fileURLToPath(new URL("./demos", import.meta.url)));
  },
};

/** The written offers' heading (sourceOffer, electronOffer), which scripts/build-release.sh looks for, and the cost
 *  term electronOffer words as nuocad.com's offer does. */
const OFFER_HEADING = "Written offer of source (LGPL 2.1, section 6(c))";
const OFFER_CHARGE = "The charge is no more than the cost of performing this distribution, such as a storage medium and postage; as a download it is free.";

/** Where the source of the LGPL libraries is offered: the archives of licenses/sources.txt at the GitHub release whose
 *  tag carries that file's hash (scripts/lgpl-sources.sh tag computes the same, docs/deploy.md), and the kernel module's,
 *  which holds its OpenCascade, at the module's own release (docs/kernel-api.md "Publishing a module"). `module` is the
 *  module's name (kernel/build/module/nuocad-kernel.id). `place` names who ships the libraries: nuocad.com, or the desktop
 *  app, whose download sits beside the archives on the same repository's releases (LGPL 2.1 §6(d),
 *  docs/plans/2026-12-20-electron-edition.md "EL4 in more detail"). With `offer`, nuocad.com's release adds its written
 *  offer of the same source (sourceOffer). */
export function lgplSources(sourcesTxt: string, module: string, { offer = false, place = "nuocad.com" }: { readonly offer?: boolean; readonly place?: string } = {}): string {
  const tag = `lgpl-sources-${createHash("sha256").update(sourcesTxt).digest("hex").slice(0, 12)}`;
  const names = sourcesTxt.split("\n").map(line => line.trim().split(/\s+/)[0]).filter(Boolean);
  const base = "https://github.com/ungerik/NuoCAD/releases";
  return [
    `Source archives (the libraries above, as ${place} ships them; a build with \`bun run build:distribution\``,
    "carries them in sources/ beside this file instead):",
    `${base}/tag/${tag}`,
    ...names.map(name => `  ${base}/download/${tag}/${name}.tar.gz`),
    "And of NuoCAD's kernel module, with all that building it again with a changed library takes:",
    `${base}/tag/kernel-${module}`,
    `  ${base}/download/kernel-${module}/nuocad-kernel-${module}-source.tar.gz`,
    "",
    ...(offer ? [sourceOffer(tag, module), ""] : []),
  ].join("\n");
}

/** The written offer of LGPL 2.1 section 6(c), beside the links above, which serve section 6(d) from another site than
 *  nuocad.com: it binds nuocad.com's operator, so only that site's release carries it (VITE_LEGAL_LINKS, as
 *  scripts/build-release.sh builds; docs/deploy.md "The source archives"). Another host's build carries the archives
 *  in sources/ itself, and an embedding app has its own distributor. */
export function sourceOffer(tag: string, module: string): string {
  return [
    OFFER_HEADING,
    "",
    "Erik Unger, who operates nuocad.com, offers any person who received NuoCAD from nuocad.com the complete",
    "corresponding machine-readable source code of the LGPL library in that copy: Open CASCADE Technology (in NuoCAD's",
    "kernel module, and through replicad-opencascadejs and opencascade.js), as the archives above hold it, including any",
    "changes made to them for NuoCAD and the scripts that build it. The charge is no more than the cost of performing",
    "this distribution, such as a storage medium and postage; as a download it is free. The offer is valid for at least",
    "three years after the last day nuocad.com serves NuoCAD with this version of the library. To ask, write to",
    `contact@unger.software and name the source releases kernel-${module} and ${tag}.`,
    "NuoCAD's own source code, which uses this library, is public at https://github.com/ungerik/NuoCAD.",
  ].join("\n");
}

/** Wraps a paragraph at the width the notices use. */
function wrapped(text: string, width = 116): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && line.length + 1 + word.length > width) lines.push(line), (line = word);
    else line = line ? `${line} ${word}` : word;
  }
  return line ? [...lines, line] : lines;
}

/** The desktop app's written offer of LGPL 2.1 section 6(c), sourceOffer's sibling, for the LGPL libraries inside
 *  Electron (FFmpeg, Blink's parts from WebKit and KHTML), whose source the archives' release does not hold
 *  (docs/plans/2026-12-20-electron-edition.md, decision 5). It binds the app's distributor, so only the desktop app's
 *  build carries it (VITE_EDITION=desktop, scripts/electron-package.ts). */
export function electronOffer(electronVersion: string): string {
  return [
    OFFER_HEADING,
    "",
    ...wrapped(
      "Erik Unger, who distributes NuoCAD's desktop app, offers any person who received it from NuoCAD's GitHub " +
        "releases the complete corresponding machine-readable source code of FFmpeg and Chromium, whose LGPL libraries " +
        `(FFmpeg, and Blink's parts from WebKit and KHTML) are in the Electron ${electronVersion} it contains, at the ` +
        `versions Electron ${electronVersion} builds them from. ${OFFER_CHARGE} The offer is valid for at least ` +
        `three years after the last day a version of the desktop app with Electron ${electronVersion} is offered there. ` +
        `To ask, write to contact@unger.software and name Electron ${electronVersion}.`,
    ),
  ].join("\n");
}

/** The desktop app's notice for Electron, which it runs in: Electron's own licence, where Chromium's are, and the
 *  written offer for Electron's LGPL libraries (electronOffer). */
export function electronNotice(electronLicence: string, electronVersion: string): string {
  return [
    "Electron",
    "",
    "The desktop app runs in Electron (https://www.electronjs.org), under the licence below. Electron includes",
    "Chromium; Chromium's licences and those of the libraries it uses are in LICENSES.chromium.html, which",
    "Help › About NuoCAD opens.",
    "",
    electronLicence.trimEnd(),
    "",
    electronOffer(electronVersion),
    "",
  ].join("\n");
}

// Keep the app's notices together so a static host needs only one licence link. VITE_EDITION=desktop
// (scripts/electron-package.ts) words them for the desktop app and adds Electron's.
let releaseOffer = false;
const licences: Plugin = {
  name: "nuocad-licences",
  apply: "build",
  configResolved(config) {
    // The flag main.tsx reads for the legal links: set in nuocad.com's release alone (scripts/build-release.sh).
    releaseOffer = config.env.VITE_LEGAL_LINKS === "nuocad.com";
  },
  generateBundle() {
    const files = ["LICENSE", "NOTICE", "licenses/Apache-2.0.txt", "licenses/LGPL-2.1.txt", "licenses/OCCT-LGPL-exception.txt",
      "licenses/sources.txt", "ATTRIBUTION.md", ...WASM_LICENCES];
    const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");
    const desktop = process.env["VITE_EDITION"] === "desktop";
    const source = [
      ...files.map(read),
      lgplSources(read("licenses/sources.txt"), read(KERNEL_ID).trim(), desktop ? { place: "this app" } : { offer: releaseOffer }),
      ...(desktop ? [electronNotice(read("node_modules/electron/LICENSE"), (JSON.parse(read("node_modules/electron/package.json")) as { version: string }).version)] : []),
    ].join("\n\n");
    this.emitFile({ type: "asset", fileName: "licences.txt", source });
  },
  transformIndexHtml() {
    return [{ tag: "link", attrs: { rel: "license", href: "./licences.txt" }, injectTo: "head" }];
  },
};

/** Draws the frame of index.html light before any script file has loaded, for a visitor who chose Light in Preferences
 *  (src/ui/prefs.ts: `nuocad.prefs`), or System on a light desktop. */
const LIGHT_FRAME = 'try{const t=JSON.parse(localStorage.getItem("nuocad.prefs")).preferences.theme;if(t==="light"||(t==="system"&&matchMedia("(prefers-color-scheme: light)").matches))document.getElementById("frame").className="light"}catch{}';

/** What index.html loads, ordered for the first paint: the frame in it is painted without waiting for any file. boot.ts
 *  runs as soon as it is there (`async`: a module script otherwise waits for every stylesheet), and what it imports, the
 *  app's chunks and stylesheet, is asked for with the page instead of once boot.ts has run. The stylesheet is only
 *  fetched here, as one in the page would hold back the paint; the import applies it and waits for it. */
const firstPaint: Plugin = {
  name: "nuocad-first-paint",
  transformIndexHtml: {
    order: "post",
    handler(html, { bundle }) {
      // The desktop app's Content-Security-Policy allows no inline script (src/electron/appFiles.ts); it loads from disk.
      if (process.env["VITE_EDITION"] !== "desktop") html = html.replace("  </body>", `    <script>${LIGHT_FRAME}</script>\n  </body>`);
      if (!bundle) return html;
      const chunks = new Map(Object.values(bundle).flatMap((c) => (c.type === "chunk" ? [[c.fileName, c] as const] : [])));
      const app = [...chunks.values()].find((c) => c.facadeModuleId?.endsWith("/src/ui/main.tsx"));
      if (!app) throw new Error("the build has no chunk for src/ui/main.tsx, which index.html preloads");
      const files = new Set<string>([app.fileName]);
      // A set visits what is added to it while it is walked.
      for (const f of files) for (const next of chunks.get(f)?.imports ?? []) files.add(next);
      const css = new Set([...files].flatMap((f) => [...(chunks.get(f)?.viteMetadata?.importedCss ?? [])]));
      const links = [
        ...[...css].map((f) => `    <link rel="preload" as="style" crossorigin href="/${f}">\n`),
        ...[...files].filter((f) => !html.includes(`/${f}"`)).map((f) => `    <link rel="modulepreload" crossorigin href="/${f}">\n`),
      ];
      return html
        .replace('<script type="module"', '<script type="module" async')
        .replace(/\n\s*<link rel="stylesheet"[^>]*>/g, "")
        .replace("  </head>", `${links.join("")}  </head>`);
    },
  },
};

export default defineConfig({
  root: "src/ui",
  plugins: [versionFile(), wasmFiles("app"), tailwindcss(), react(), watchDemos, licences, scopeNuocadCss, firstPaint],
  worker: { format: "es" },
  // For ?kernel=replicad (src/runtime/worker-replicad.ts): OCCT's package locates its .wasm through the URL the worker
  // passes; pre-bundling would move it. replicad is named because that worker imports it late, where the dev server's scan
  // does not look: found only then, it would be bundled while the page loads, and every library the page is loading
  // answers 504.
  // What the worker alone loads, and later (the readers of packed and compressed model files), is named here: found only as
  // a file is inserted, the dev server would bundle it then and reload the page under the user.
  optimizeDeps: { include: ["replicad", "fzstd", "meshoptimizer/decoder", "three/examples/jsm/loaders/EXRLoader.js", "three/examples/jsm/loaders/TGALoader.js", "three/examples/jsm/loaders/TIFFLoader.js"], exclude: ["replicad-opencascadejs"] },
  build: { outDir: "../../dist/app", emptyOutDir: true, target: "es2022" },
  server: { port: 5173, strictPort: false },
});
