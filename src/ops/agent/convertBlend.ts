// solid.convert_blend: fillets made chamfers, and chamfers fillets, where they stand in the timeline. Ported from
// crates/engine/src/cmd/edit.rs (convert_blend_kind) of solidcraft at ca999a7d371d45aae4e5380d6d927442a1d949fd (MIT OR
// Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md).
//
// The step keeps its id, so its name, its place, its edges, its size with the expression in it, and what later steps say of
// the faces it made (`<step>:blend(<edge>)`) all stay. The fold does the change (log/document.ts convertedBlend); here is
// what may be changed, and what of a feature the other kind has no word for.

import { CONVERT_BLEND_COMMAND, ROOT_COMPONENT, type FoldedStep } from "../../log/document.js";
import type { Meta, OpResult } from "../cadops.js";
import { badParams, fail, ok, type Result } from "../errors.js";
import { featureByKey, featuresOf, type Feature } from "../timeline.js";
import { withContext, type AgentHost } from "./host.js";
import { harmOf, impactOf } from "./impact.js";

export type Blend = "fillet" | "chamfer";
const KIND: Readonly<Record<string, Blend>> = { "solid.fillet": "fillet", "solid.chamfer": "chamfer" };

/** Why a fillet or a chamfer has no counterpart of the other kind, or null. */
function unlike(step: FoldedStep): string | null {
  const p = step.params;
  if (p["type"] === "full_round") return "a full round has no radius of its own, and a chamfer needs a distance: timeline.delete it and chamfer the edges of its end";
  if (p["angle"] !== undefined) return "a fillet has no angle: set `angle` to null with timeline.edit first, which leaves the distance alone";
  if (p["distance2"] !== undefined) return "NuoCAD's fillet has one radius: set `distance2` to null with timeline.edit first";
  return null;
}

export function convertBlends(h: AgentHost, p: { readonly features: readonly string[]; readonly to?: Blend; readonly allow_errors?: boolean }, meta: Meta): Result<OpResult> {
  const id = CONVERT_BLEND_COMMAND, before = h.now(), all = featuresOf(before.state, before.folded), stored = new Map(h.stored().steps.map((s) => [s.stepId, s]));
  const rows: { f: Feature; from: Blend; to: Blend; size: unknown; dropped: string[] }[] = [];
  for (const [i, key] of p.features.entries()) {
    const at = `/features/${i}`, f = featureByKey(all, before.folded, key);
    if ("error" in f) return fail(badParams(id, at, `a fillet or a chamfer of the timeline, by its step id or its name: ${f.error}`, key));
    if (rows.some((r) => r.f.id === f.id)) return fail(badParams(id, at, "each feature once", key));
    const step = stored.get(f.id)!, from = KIND[step.command];
    if (!from) return fail(badParams(id, at, `a fillet or a chamfer: ${f.name} is a ${step.command}`, key));
    const to = p.to ?? (from === "fillet" ? "chamfer" : "fillet");
    if (to === from) return fail(badParams(id, at, `a ${to === "fillet" ? "chamfer" : "fillet"}: ${f.name} is a ${from} already`, key));
    const why = unlike(step);
    if (why) return fail(withContext(badParams(id, at, `a ${from} that a ${to} can stand for: ${why}`, key), { feature: f.id, definition: step.params }));
    rows.push({ f, from, to, size: step.params[from === "fillet" ? "radius" : "distance"], dropped: ["corner", "flip"].filter((k) => step.params[k] !== undefined && step.params[k] !== false && step.params[k] !== "mitre" && step.params[k] !== "miter") });
  }
  return h.unit(meta, (next) => {
    for (const to of ["chamfer", "fillet"] as const) {
      const steps = rows.filter((r) => r.to === to).map((r) => r.f.id);
      if (!steps.length) continue;
      const done = h.appendOp(id, { steps, to }, next(), h.mintStep(), ROOT_COMPONENT);
      if (!done.ok) return done;
    }
    const impact = impactOf(before, h.now(), h.replayer());
    if (harmOf(impact) && p.allow_errors !== true) {
      const broken = impact.features.breaking.map((b) => `${b.name} (${b.error})`);
      return fail(withContext(badParams(id, "/allow_errors", `true, which converts them all the same: with it ${broken.length ? `${broken.slice(0, 5).join(", ")} would fail` : "a reference, a joint or a requirement would no longer hold"}`, p.allow_errors), { impact }));
    }
    const dropped = rows.filter((r) => r.dropped.length).map((r) => `${r.f.name}: a fillet has no ${r.dropped.join(" and no ")}, which went`);
    const r = h.reply(meta, before.state, rows[0]!.f.id);
    return ok({ ...r, warnings: [...(r.warnings ?? []), ...dropped], converted: rows.map((x) => ({ feature: x.f.id, name: x.f.name, from: x.from, to: x.to, size: x.size })), impact } as unknown as OpResult);
  });
}
