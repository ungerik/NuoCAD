// MCP Apps (docs/plans/2026-12-18-agent-views.md, step V11; the extension `io.modelcontextprotocol/ui`,
// github.com/modelcontextprotocol/ext-apps, specification 2026-01-26): what NuoCAD's MCP layer knows of it, as plain
// values. A tool names the UI a host shows below its call in `_meta.ui.resourceUri`, and who may call it in
// `_meta.ui.visibility`; a resource of `text/html;profile=mcp-app` is that UI, its `_meta.ui` the sandbox it asks for.
// Nothing here imports the MCP SDK or the extension's package: the core layer passes `_meta` through as it is, and a
// host that does not know the extension never sees anything else change.

import { isRecord } from "../util/json.js";

/** The MIME type of an MCP App's HTML. */
export const APP_MIME = "text/html;profile=mcp-app";

/** Who may call a tool (`_meta.ui.visibility`): the model, the app, or both (absent). */
export type AppVisibility = "model" | "app";

/** A tool's `_meta.ui`, as NuoCAD's tools write it. */
export interface ToolUiMeta {
  readonly resourceUri?: string;
  readonly visibility?: readonly AppVisibility[];
}

/** The `_meta` of a tool with a UI, or of a tool only its UI calls. */
export function uiMeta(ui: ToolUiMeta): { readonly ui: ToolUiMeta } {
  return { ui: { ...ui, ...(ui.visibility ? { visibility: [...ui.visibility] } : {}) } };
}

/** Whether a tool's `_meta` keeps it from the model: its visibility names the app and not the model. */
export function appOnly(meta: unknown): boolean {
  const ui = isRecord(meta) ? meta["ui"] : undefined;
  const v = isRecord(ui) ? ui["visibility"] : undefined;
  return Array.isArray(v) && !v.includes("model");
}

/** The page a tool's `_meta` names (`ui://…`), null for a tool without one. */
export function pageOf(meta: unknown): string | null {
  const ui = isRecord(meta) ? meta["ui"] : undefined;
  const uri = isRecord(ui) ? ui["resourceUri"] : undefined;
  return typeof uri === "string" ? uri : null;
}

/** The tools of `list` a model should see: all but those only an app calls. NuoCAD's servers list every tool to every
 *  client and leave this to it, as the extension does: a client can handle app-only tools without naming the extension in
 *  its `initialize` (Claude Code 2.1.354 keeps them from its model and passes them on to T3 Code), and one left out of
 *  the list is one its app may not call. For a caller that hands a list to a model itself. */
export function modelTools<T>(list: readonly T[]): T[] {
  return list.filter((t) => !appOnly(isRecord(t) ? t["_meta"] : undefined));
}
