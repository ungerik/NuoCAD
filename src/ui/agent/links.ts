// Linked STEP files for an agent on the app's Agent access (step A3a, AGENTS.md "Agent parity"; the MCP server's host
// is src/mcp/links.ts, whose result shapes and update workflow these share): the app is the host that reads the files,
// through the handles the browser keeps (src/ui/linkHandles.ts), never asking the person for anything an agent cannot
// click.
//
// - component.links (a read): each link with the host's fields, found, changed, state and reason, from the handles the
//   page may read without asking (queryPermission "granted"); a handle the browser wants permission for, or no handle in
//   this browser, is state needs_permission with what the person does about it.
// - component.update_links (the file tool): the granted files read again, each changed one added as an asset and one
//   component.apply_link_update made of them all (bringInLinks); a file that needs the person's permission keeps its
//   bodies and is named in failed, with the click that gives it.
// - component.relink: refused. A browser gives a page no file by its path and opens its picker only on the person's
//   click, so only the person can pick the new file (Relink… in File › Update Links…).

import { bringInLinks, broughtInResult, chooseLinks, readCoreLinks, sessionLinkHost, stepAssetHash, type LinkEntry, type LinkRead } from "../../mcp/links.js";
import type { CommandHandler, ToolOverride } from "../../mcp/tools.js";
import { answer, type Wrapper } from "../../mcp/tool.js";
import { clip, preview } from "../../ops/errors.js";
import { isRecord } from "../../util/json.js";
import { readLink, type Read } from "../linkHandles.js";

/** Where the person gives what an agent cannot: the dialog, and its Update or Relink… click. */
const DIALOG = "File › Update Links…";

/** Why a link's file was not read, worded for an agent: what the person does about it. */
export function agentReason(r: Extract<Read, { badge: unknown }>): string {
  switch (r.unread) {
    case "permission":
      return `the browser needs the person's permission to read the file: they give it with a click on Update in ${DIALOG}`;
    case "no_handle":
      return `this browser keeps no handle for the file (inserted elsewhere, or in a browser without file handles): the person picks it with Relink… in ${DIALOG}`;
    default:
      return r.reason;
  }
}

/** A link with the host's fields, as the MCP server's withLinkStates answers them. */
async function withHostFields(l: LinkEntry): Promise<Record<string, unknown>> {
  const r = await readLink(l, false);
  if (!("badge" in r)) return { ...l, found: true, changed: r.hash !== stepAssetHash(l.path) };
  if (r.unread === "permission" || r.unread === "no_handle") return { ...l, found: null, changed: null, state: "needs_permission", reason: agentReason(r) };
  return { ...l, found: false, changed: null, state: r.unread === "missing" ? "missing" : r.unread === "not_allowed" ? "not_allowed" : "unreadable", reason: r.reason };
}

/** The read tool's component.links with the host's fields (found, changed, state, reason), one file after another. */
export const withAppLinkStates: Wrapper = async (call, next) => {
  const r = await next(call);
  if (call.tool.name !== "read" || call.args["id"] !== "component.links" || r.isError || !isRecord(r.structured)) return r;
  const value = r.structured["value"];
  if (!isRecord(value) || !Array.isArray(value["links"])) return r;
  const links: Record<string, unknown>[] = [];
  for (const l of value["links"] as LinkEntry[]) links.push(await withHostFields(l));
  return { ...r, ...answer({ ...r.structured, value: { ...value, links } }) };
};

const update: CommandHandler = async (params, ctx) => {
  const id = "component.update_links";
  const links = await readCoreLinks(ctx);
  if (!Array.isArray(links)) return { structured: null, error: links };
  const chosen = chooseLinks(links, params, id);
  if (!Array.isArray(chosen)) return { structured: null, error: chosen };
  // One file after another, never asking: a file the browser wants permission for stays unread (readLink).
  const items: { link: LinkEntry; read: LinkRead }[] = [];
  for (const l of chosen) {
    const r = await readLink(l, true);
    items.push({ link: l, read: "badge" in r ? { error: `${l.file}: ${agentReason(r)}` } : r });
  }
  return broughtInResult(await bringInLinks(items, sessionLinkHost(ctx), params["keep_units"] === true));
};

const relink: CommandHandler = async (params) => {
  const shownPath = clip(JSON.stringify(params["path"]) ?? String(params["path"]));
  return {
    structured: null,
    error: {
      code: "Unavailable",
      what: `component.relink: in the app an agent cannot pick a linked file's new place: a browser gives a page no file by its path (${shownPath}), and opens its file picker only on the person's click`,
      recovery: `ask the person to pick the file with Relink… in ${DIALOG} (or on the component's context menu in the browser tree); component.links then names the new file`,
      sideEffects: "none",
      context: { id: "component.relink", effects: "file-io", component: preview(params["component"]), path: preview(params["path"]) },
    },
  };
};

/** The file-io commands the app runs for an agent (nuocadTools' `files` and nuocadResources' `files`). */
export function appLinkHandlers(): Record<string, CommandHandler> {
  return { "component.update_links": update, "component.relink": relink };
}

/** The file tool as the app serves it: the linked files' commands, the design links' (./designLinks.ts) and the kept designs'
 *  (./recovery.ts), not a save or an open. */
export const APP_FILE_TOOL: ToolOverride = {
  description:
    "Run a linked-file, design-link or recovery command in the app. doc.link makes a link that holds the open design (or plays a demo), for the user to pass on: a short one comes back as text, a long one opens in the user's Copy Link window, which has its Copy button; never type a long link out. doc.open_link opens the design of a link as doc.open would: the app asks the user first when the open design has unsaved changes. doc.recovery_list lists the designs with unsaved changes that a crash or a closed tab left, doc.recover opens one and doc.recovery_discard deletes them. component.update_links reads again the linked STEP files the browser lets this page read without asking and brings their changes in as one undo step, answering what was updated, unchanged and failed with a report per file; a file the browser wants the person's permission for keeps its bodies and is named in failed (the person gives it with a click on Update in File › Update Links…). component.relink is refused here: only the person can pick a file (Relink… in File › Update Links…). Call read with component.links first: its state and reason say which files can be read.",
};
