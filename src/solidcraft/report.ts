// What the hosts say about a converted solidcraft design (docs/plans/2026-12-28-solidcraft-files.md): the project it opens
// as, a sentence for the status line, and the report cut to what an agent's answer holds. Apart from ./convert.ts, so
// that the page and a server hold no converter: the runtime loads it when a solidcraft file is opened.

import { newProject, type Project } from "../project/container.js";
import type { SolidcraftReport } from "./convert.js";

/** The converted design as a project of its own: Save asks where, as it never writes a solidcraft file. */
export function projectOf(converted: { readonly log: string; readonly assets: Readonly<Record<string, Uint8Array>> }): Project {
  return { ...newProject(converted.log), files: new Map(Object.entries(converted.assets)) };
}

const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? "" : "s"}`;

/** How the conversion went, in a sentence without a full stop. */
export function summaryOf(r: SolidcraftReport): string {
  const whole = r.converted === r.features;
  const parts = [whole ? `converted from solidcraft with ${r.features === 1 ? "its one feature" : `all ${r.features} features`}` : `converted from solidcraft: ${r.converted} of its ${count(r.features, "feature")}`];
  const differ = new Set(r.changed.map((c) => c.feature)).size;
  if (differ) parts.push(`${differ} came out different`);
  const other = r.left_out.length - (r.features - r.converted);
  if (other > 0) parts.push(`${count(other, "other part")} left out`);
  return parts.join(", ");
}

/** The most entries of each list an agent is told, and the most characters of one text. */
export const MAX_TOLD = 100, MAX_TOLD_CHARS = 400;

/** The report as doc.open answers it: long lists cut, with how many entries are not shown. */
export function toldOf(r: SolidcraftReport) {
  const cut = (s: string) => (s.length > MAX_TOLD_CHARS ? `${s.slice(0, MAX_TOLD_CHARS - 1)}…` : s);
  const more = r.left_out.length + r.changed.length - Math.min(r.left_out.length, MAX_TOLD) - Math.min(r.changed.length, MAX_TOLD);
  return {
    from: `solidcraft/${r.format}`,
    features: r.features,
    converted: r.converted,
    left_out: r.left_out.slice(0, MAX_TOLD).map((x) => ({ feature: cut(x.feature), type: cut(x.type), why: cut(x.why) })),
    changed: r.changed.slice(0, MAX_TOLD).map((x) => ({ feature: cut(x.feature), what: cut(x.what) })),
    ...(more ? { not_shown: more } : {}),
  };
}
