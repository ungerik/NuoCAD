// The live 3D view as an MCP resource (docs/plans/2026-12-18-agent-views.md, step V11): `ui://nuocad/viewer.html`, of
// the MCP App MIME type, the HTML a client that shows MCP Apps frames below a show_design call. It asks for no network
// (the extension's default CSP: nothing to fetch, three.js is inside) and for the three display modes. Node only (its
// HTML comes from viewerHtml.ts): nuocad-mcp, nuocad-bridge and the desktop app's main process serve it.

import { APP_MIME } from "../apps.js";
import { defineResource, type Resource } from "../resources.js";
import { VIEWER_URI } from "../view.js";
import { viewerHtml } from "./viewerHtml.js";

/** The resource's `_meta.ui`: the sandbox and display the view asks the host for. */
export const VIEWER_RESOURCE_META = {
  ui: {
    csp: { connectDomains: [], resourceDomains: [] },
    prefersBorder: false,
    availableDisplayModes: ["inline", "fullscreen", "pip"],
    preferredDisplayMode: "inline",
  },
} as const;

/** The live 3D view's resource. */
export function viewerResource(): Resource {
  return defineResource({
    uri: VIEWER_URI,
    name: "nuocad-3d-view",
    title: "NuoCAD's live 3D view",
    description: "The MCP App a client shows below show_design: the design in 3D, following every change, with what the agent lit and what the user picks.",
    mimeType: APP_MIME,
    _meta: VIEWER_RESOURCE_META,
    read: () => viewerHtml(),
  });
}

/** Whether a resource read names a resource of the live view (the bridge answers these itself). */
export const isViewerUri = (uri: string): boolean => uri === VIEWER_URI;
