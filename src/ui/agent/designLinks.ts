// doc.link and doc.open_link for an agent on the app's Agent access (src/ops/commands/link.ts): File › Copy Link… and
// Open Link… with the person at the page, who is asked about unsaved changes and gets a long link in the Copy Link window.

import type { CommandHandler, HandlerResult } from "../../mcp/tools.js";
import { linkAdvice, linkOptions, MAX_TYPED_LINK, tooLongLink } from "../../mcp/designLinks.js";
import { linkResult, linkResultOf, MAX_MADE_LINK, readLinkText, resultsDiffer } from "../../project/link.js";
import { version } from "../../version.js";
import { copyableLink, linkedDesign } from "../copyLink.js";
import { useDemos } from "../dialogs/demosState.js";
import { openCopyLink } from "../linkWindow.js";
import { openTextLink } from "../openLink.js";
import { openRevision, useStore } from "../store.js";

const refuse = (code: "BadParams" | "Conflict" | "Internal", what: string, recovery: string): HandlerResult => ({ structured: null, error: { code, what, recovery, sideEffects: "none", context: {} } });

const link: CommandHandler = async (params) => {
  const o = linkOptions(params);
  if ("error" in o) return { structured: null, error: o.error };
  const demoName = params["demo"] as string | undefined;
  const demo = demoName === undefined ? null : (useDemos.getState().list.find((d) => d.name === demoName) ?? null);
  if (demoName !== undefined && !demo) return refuse("BadParams", `there is no demo "${demoName}"`, `use one of ${useDemos.getState().list.map((d) => d.name).join(", ")}`);
  if (!demo && openRevision(useStore.getState()) === 0) return refuse("BadParams", "the design is empty: nothing was built yet", "build something first, or name a demo");
  const design = demo ? null : await linkedDesign(false);
  if (design && "error" in design) return refuse("Internal", design.error, "retry");
  const text = demo ? copyableLink({ demo: demo.name }, o.options) : copyableLink(design as { data: string; name: string }, o.options);
  if (text.length > MAX_MADE_LINK) return { structured: null, error: tooLongLink(text.length).error };
  const short = text.length <= MAX_TYPED_LINK;
  if (!short) openCopyLink(demo, o.options);
  const advice = linkAdvice(text.length);
  const revision = design && "revision" in design ? design.revision : undefined;
  return { structured: { ...(short ? { link: text } : { shown: true }), characters: text.length, left_out: design && "left" in design ? [...design.left] : [], ...(advice ? { advice } : {}) }, ...(revision !== undefined ? { revision } : {}) };
};

const openLink: CommandHandler = async (params) => {
  const text = params["link"] as string;
  const read = readLinkText(text);
  const done = await openTextLink(text);
  if (typeof done === "object") return refuse("BadParams", done.error.join(" "), "open another link; the design that was open stays as it was");
  if (done === "replaced") return refuse("Conflict", "another link was opened meanwhile", "read the design before going on");
  if (done === "kept") return refuse("Conflict", "the user kept the design that is open", "ask the user before trying again");
  const s = useStore.getState();
  const playing = useDemos.getState().playing;
  const made = !playing && s.doc.project ? linkResultOf(s.doc.project) : null;
  const differs = made && s.snapshot && resultsDiffer(made, linkResult(s.snapshot.state, version)) ? `made with NuoCAD ${made.version}; this version builds something else from the same steps` : null;
  const ignored = read.ok && read.link ? read.link.ignored : [];
  return {
    structured: { name: playing?.demo.title ?? s.doc.name, opened: playing ? (playing.watch.view ? "view" : "play") : "edit", ...(ignored.length ? { left_out: [...ignored] } : {}), ...(differs ? { differs } : {}), warnings: [] },
    revision: openRevision(s),
  };
};

/** The design links' handlers for the file tool, beside the linked files' (./links.ts). */
export function appDesignLinkHandlers(): Record<string, CommandHandler> {
  return { "doc.link": link, "doc.open_link": openLink };
}
