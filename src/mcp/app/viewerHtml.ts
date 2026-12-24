// The live 3D view's HTML as the server reads it (docs/plans/2026-12-18-agent-views.md, step V11): from the virtual
// module a Vite build puts in (scripts/lib/mcpAppViewer.ts), or, running from the sources under bun, built here once on
// the first read. Node only: the tab never serves the HTML (nuocad-bridge and the desktop app's main process answer for
// it, src/bridge/relay.ts), so the app's bundle does not carry three.js twice.
/// <reference path="./virtual.d.ts" />

import { errorText } from "../../util/error.js";

let html: Promise<string> | null = null;

/** The viewer's HTML; refused with why when this NuoCAD holds no build of it. */
export function viewerHtml(): Promise<string> {
  html ??= load().catch((e: unknown) => ((html = null), Promise.reject(e)));
  return html;
}

async function load(): Promise<string> {
  try {
    return (await import("virtual:nuocad-mcp-viewer")).default;
  } catch (built) {
    // From the sources (no Vite in between): the build script beside them. Its path is put together at run time, so
    // no bundler follows it into a package.
    const here = import.meta.url;
    const at = here.lastIndexOf("/src/mcp/app/");
    if (at < 0) throw new Error(`the 3D viewer is not built into this NuoCAD (${errorText(built)})`);
    const script = `${here.slice(0, at)}/scripts/lib/mcpAppViewer.ts`;
    const m = (await import(/* @vite-ignore */ script)) as { buildViewerHtml: () => Promise<string> };
    return m.buildViewerHtml();
  }
}
