// Copy Link… and Open Link… (docs/plans/2026-12-27-design-links.md, L2; the windows are dialogs/CopyLinkWindow.tsx): a
// link that carries the open design, or one of a built-in demo, made with the options the person picks.

import { newProject } from "../project/container";
import { designLink, linkProject, linkResult, LONG_LINK, MAX_MADE_LINK, toBase64Url, type LinkOptions } from "../project/link";
import { version } from "../version";
import { errorText } from "../util/error";
import { writeOff } from "./file";
import { reloadOnHotUpdate } from "./hot";
import { closeCopyLink, useCopyLink } from "./linkWindow";
import { onDesignLeft, useStore } from "./store";
import { logIdOf, recorder } from "./track";

onDesignLeft(() => useCopyLink.getState().open === "copy" && !useCopyLink.getState().demo && closeCopyLink());

/** The open design as a link carries it: its file as base64url, its name and what was left out; or why there is none. */
export async function linkedDesign(sessions: boolean): Promise<{ readonly data: string; readonly name: string; readonly left: readonly string[]; readonly revision: number } | { readonly error: string }> {
  const s = useStore.getState();
  const r = await s.fetchLog();
  if (!r.ok) return { error: r.error.what };
  const { doc, snapshot, replay } = useStore.getState();
  const files = new Map(doc.project?.files ?? []);
  for (const [name, bytes] of Object.entries(r.assets)) files.set(name, bytes);
  const track = recorder.text(logIdOf(r.log).first);
  if (track) files.set(`sessions/${track.id}.jsonl`, new TextEncoder().encode(track.text));
  // What it builds, when the design shown is the one the log is of (a replay shows another, maybe at the same revision).
  const state = !replay && snapshot?.state.revision === r.revision ? snapshot.state : null;
  const { project, left } = linkProject({ ...(doc.project ?? newProject("")), log: r.log, files }, state && linkResult(state, version), sessions);
  try {
    return { data: toBase64Url(await writeOff(project)), name: doc.name, left, revision: r.revision };
  } catch (e) {
    return { error: errorText(e) };
  }
}

/** What to say about a link's length, or null for one that fits everywhere. */
export function lengthAdvice(link: string): { readonly text: string; readonly tooLong: boolean } | null {
  const n = link.length.toLocaleString("en");
  if (link.length > MAX_MADE_LINK) return { tooLong: true, text: `The link would be ${n} characters long, more than programs pass on. Send the design as a file (File › Save a Copy Without Sessions…), or put that file on a website and share its address with File › Open Link….` };
  if (link.length > LONG_LINK) return { tooLong: false, text: `The link is ${n} characters long. Some chat apps cut it (Discord takes 2,000 characters): try it, or send it by email.` };
  return null;
}

export function copyableLink(what: { readonly demo: string } | { readonly data: string; readonly name: string }, options: LinkOptions): string {
  return "demo" in what ? designLink({ kind: "demo", name: what.demo }, options) : designLink({ kind: "file", data: what.data }, { ...(what.name !== "Untitled" ? { name: what.name } : {}), ...options });
}

// It subscribes at load: a hot update reloads the page rather than subscribing twice (hot.ts).
reloadOnHotUpdate(import.meta.hot);
