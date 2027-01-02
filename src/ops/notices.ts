// Notices on a mutation result (docs/plans/2026-11-21-agent-interface.md, stage 1, part 1c): rules over the document
// before and after an entry and its change report that point at what an agent likely did not mean. A notice never
// refuses and never changes evaluation.status; `warnings` keeps its meaning (open problems elsewhere on the path).

import type { Entry } from "../log/document.js";
import { looseEnds } from "../sketch/ends.js";
import { outerCurves } from "../sketch/profiles.js";
import { CHANGED_LIMIT, requirementChanges, stepChanges } from "./changed.js";
import type { Replayer, ReplayState } from "./replay.js";

export interface Notice {
  /** `retains_external`: component.paste_new's copy still uses something outside itself (cadops.ts pasteNewComponent,
   *  src/ops/pastenew.ts retainedOf; upstream PasteNewResult.notices, in its words); `entities` names the copy's step
   *  and the step outside. `folded`: component.paste_new's copy holds a body as a snapshot from where a step outside
   *  changed it, its earlier steps folded into it (upstream's fold notices, component_clone_external.rs 738-755);
   *  `entities` names the snapshot's import and the step outside. `kept_value`: component.extract's new design holds a
   *  value of this one as the number it is now. `material_changed`: a body of the design
   *  component.replace_with_link links is of another material than the one it replaces. */
  readonly code: "profiles_changed" | "open_ends" | "not_fully_constrained" | "steps_broke" | "requirement_failed" | "requirement_unknown" | "requirement_conflict" | "retains_external" | "folded" | "left_out" | "kept_value" | "material_changed";
  readonly what: string;
  /** What it points at; at most CHANGED_LIMIT, the rest counted in `entities_omitted`. */
  readonly entities?: string[];
  readonly entities_omitted?: number;
}

/** A notice naming `entities`, cut to CHANGED_LIMIT as the change report's lists are. */
function notice(code: Notice["code"], what: string, entities: readonly string[]): Notice {
  const omitted = entities.length - CHANGED_LIMIT;
  return { code, what, entities: entities.slice(0, CHANGED_LIMIT), ...(omitted > 0 ? { entities_omitted: omitted } : {}) };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The notices of `entry`, which changed `before` into `after`. */
export function noticesOf(before: ReplayState, after: ReplayState, entry: Entry, replayer: Pick<Replayer, "profiles">): Notice[] {
  const out: Notice[] = [];
  // profiles_changed: a sketch's regions differ although no curve was added or removed (a dimension pulled the outline
  // through itself, or a loop moved into another region's hole).
  for (const [id, a] of after.sketches) {
    const b = before.sketches.get(id);
    if (!b || b.hash === a.hash) continue;
    const ids = (s: typeof a) => s.model.curves.map((c) => c.id).sort().join("\u0000");
    if (ids(a) !== ids(b)) continue;
    // A region is its outer loop's curves and each hole's, so a loop moved into another region's hole (two discs becoming
    // a ring and its hole) counts; the regions compare as a sorted list, so a region duplicated counts too.
    const loop = (curves: readonly string[]) => [...new Set(curves)].sort().join(",");
    const regions = (s: typeof a) => replayer.profiles(s).profiles.map((p) => [loop(outerCurves(p)), ...p.holes.map((h) => loop(h.segments.map((x) => x.curveId))).sort()].join("|")).sort();
    const rb = regions(b), ra = regions(a);
    if (rb.length === ra.length && rb.every((r, i) => r === ra[i])) continue;
    const curves = [...new Set(replayer.profiles(a).profiles.flatMap(outerCurves))];
    out.push(notice("profiles_changed", `the regions of the sketch changed although no curve was added or removed: ${rb.length} before, ${ra.length} after`, curves));
  }
  // On sketch.finish: open ends and freedom left.
  if (entry.kind === "op" && entry.command === "sketch.finish") {
    const sk = after.sketches.get(String(entry.params["sketch"]));
    if (sk) {
      const open = looseEnds(sk.model).open;
      if (open.length) out.push(notice("open_ends", `the sketch closes with ${plural(open.length, "open end")}`, open.map((e) => e.point)));
      if (sk.report.dof > 0) out.push({ code: "not_fully_constrained", what: `the sketch closes with ${plural(sk.report.dof, "degree", "degrees")} of freedom: a later change can move it` });
    }
  }
  // steps_broke: a later step that built before does not now.
  // All of them: the change report lists at most CHANGED_LIMIT.
  const broke = stepChanges(before, after, entry).filter((s) => s.before === "ok" && (s.after === "failed" || s.after === "conflict" || s.after === "skipped"));
  if (broke.length) out.push(notice("steps_broke", `${plural(broke.length, "later step")} no longer ${broke.length === 1 ? "builds" : "build"}`, broke.map((s) => s.step)));
  // requirement_failed, _unknown, _conflict: a requirement (passing before, or new) that is now in that status
  // (requirements.ts); requirement.list says why.
  const moved = requirementChanges(before, after);
  const into = (status: string) => moved.filter((m) => m.after === status).map((m) => m.step);
  const failed = into("fail"), unknown = into("unknown"), conflicting = into("conflict");
  if (failed.length) out.push(notice("requirement_failed", `${plural(failed.length, "requirement")} ${failed.length === 1 ? "fails" : "fail"} now (requirement.list says why)`, failed));
  if (unknown.length) out.push(notice("requirement_unknown", `${plural(unknown.length, "requirement")} cannot be checked now (requirement.list says why)`, unknown));
  if (conflicting.length) out.push(notice("requirement_conflict", `${plural(conflicting.length, "requirement")} ${conflicting.length === 1 ? "names" : "name"} a body or face the design no longer has (requirement.list says which)`, conflicting));
  return out;
}
