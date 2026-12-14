// Take over (docs/plans/2026-11-18-construction-replay.md, "Feature demos", D4): a watched demo becomes the person's
// own design at the step shown. This is the project side, without the browser: the project cut at a revision, so its
// log holds the entries up to it (undo walks back through them) and its session tracks and voice notes say nothing of
// the steps that were dropped.

import { audioOf, removeAudio } from "./audio.js";
import type { Project } from "./container.js";

/** Kinds of track event that describe the view at a revision rather than the step about to be made: kept at the cut
 *  revision itself, where the tool, dialog, caption and picks belong to the step dropped (src/ui/track.ts keys them
 *  at the revision before their step lands). */
const VIEW_KINDS: ReadonlySet<string> = new Set(["camera", "viewport", "selection", "display", "tab"]);

/** `project` as it stood at log revision `revision` (0: the empty design): its log's first `revision` entries, each
 *  session track ending there, and the voice notes recorded at or before it. A track that begins after it, whose
 *  header cannot be read, or any track at revision 0 (a log without entries, which no track's header can name) is left
 *  out: a replay could not place it. Other files are kept. */
export function projectUpTo(project: Project, revision: number): Project {
  const lines = project.log.split("\n").filter((l) => l.trim() !== "");
  const log = lines.slice(0, 1 + Math.max(0, revision)).join("\n") + "\n";
  const files = new Map(project.files);
  for (const [name, bytes] of project.files) {
    if (!/^sessions\/[^/]+\.jsonl$/.test(name)) continue;
    const cut = trackUpTo(new TextDecoder().decode(bytes), revision);
    if (cut === null) files.delete(name);
    else files.set(name, new TextEncoder().encode(cut));
  }
  let out: Project = { ...project, log, files };
  for (const clip of audioOf(out).clips) {
    if (clip.rev <= revision) continue;
    const r = removeAudio(out, clip.id);
    // An index this app cannot rewrite stays as it is: a replay skips a note past the log's revision with a warning.
    if (r.ok) out = r.project;
  }
  return out;
}

/** A session track's text ending at `revision`, or null when nothing of it is left or its header is unreadable. */
function trackUpTo(text: string, revision: number): string | null {
  const lines = text.split("\n").filter((l) => l.trim() !== "");
  let header: { log?: { from?: unknown; to?: unknown } } & Record<string, unknown>;
  try {
    header = JSON.parse(lines[0] ?? "") as typeof header;
  } catch {
    return null;
  }
  const from = header?.log?.from, to = header?.log?.to;
  if (typeof from !== "number" || typeof to !== "number" || from > revision || revision <= 0) return null;
  const kept: string[] = [];
  // The dialog and tool the kept events leave out, and the time of the last one: the step that landed at the cut closed
  // them at the cut revision, among the events dropped with the next step's, so the cut closes them again.
  const open: Record<"dialog" | "tool", boolean> = { dialog: false, tool: false };
  let t = 0;
  for (const l of lines.slice(1)) {
    let e: { rev?: unknown; kind?: unknown; t?: unknown; dialog?: unknown; tool?: unknown };
    try {
      e = JSON.parse(l) as typeof e;
    } catch {
      continue;
    }
    if (typeof e.rev !== "number" || !(e.rev < revision || (e.rev === revision && VIEW_KINDS.has(String(e.kind))))) continue;
    kept.push(l);
    if (typeof e.t === "number") t = Math.max(t, e.t);
    if (e.kind === "dialog" || e.kind === "tool") open[e.kind] = e[e.kind] != null;
  }
  if (open.dialog) kept.push(JSON.stringify({ rev: revision, t, kind: "dialog", dialog: null }));
  if (open.tool) kept.push(JSON.stringify({ rev: revision, t, kind: "tool", tool: null }));
  return [JSON.stringify({ ...header, log: { ...header.log, to: Math.min(to, revision) } }), ...kept].join("\n") + "\n";
}
