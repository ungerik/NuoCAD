// "Every body this step makes" where a command takes bodies: the params that list steps beside the ones that list bodies.
//
// Ported from solidcraft at 0b976da3bc2406ccde5b057f049805e1a13a8ab6 (MIT OR Apache-2.0, taken under MIT; see NOTICE and
// ATTRIBUTION.md): `target_features`, `tool_features` and `body_features` (#23780, #35016), crates/doc/src/eval.rs
// (resolve_body_inputs, feature_body_names): behaviour, not the Rust.
//
// - A step is named by its step id, as every reference of NuoCAD's is (upstream takes a feature's number or its name), so a
//   rename changes nothing. The bodies are worked out each time the design is rebuilt, never recorded.
// - A step's bodies are those it made or changed that stand where the step taking them runs: one a later step used up is
//   not among them, one a later step changed is taken as it is there. An import's or an extension step's are its
//   generated steps', a split's the body it cut and its further pieces.
// - Bodies listed by name come first, then each step's in the order they were made, each body once. With a step listed, a
//   named body or a step that has nothing to give is left out with a warning; when none is left the step fails, and never
//   falls back to every body.
// - Left out of the port: `body_features` with solid.move's `copy` (each copy is a step of its own here, so their number
//   can't follow) and on surface.thicken (which grows one surface).

import { MAX_ID_CHARS, type FoldedStep } from "../log/document.js";
import { bodiesOwner, type FeatureKey } from "../log/stepOrder.js";

/** The most steps a list names (cadops.ts MAX_BODY_REFS holds the bodies to the same). */
export const MAX_FEATURE_REFS = 1000;

/** Per command that takes bodies by step: the param that lists the steps, and the one that lists bodies by name. */
export const FEATURE_SELECTIONS: Readonly<Record<string, { readonly features: FeatureKey; readonly bodies: "targets" | "tools" | "bodies" }>> = {
  ...Object.fromEntries(["solid.extrude", "solid.revolve", "solid.sweep", "solid.loft", "solid.pipe", "solid.coil", "solid.emboss", "surface.thicken"].map((c) => [c, { features: "target_features", bodies: "targets" }] as const)),
  "solid.combine": { features: "tool_features", bodies: "tools" },
  "solid.move": { features: "body_features", bodies: "bodies" },
  "solid.remove": { features: "body_features", bodies: "bodies" },
  "surface.stitch": { features: "body_features", bodies: "bodies" },
};

/** The steps a step takes every body of, or null when it lists none. */
export function featureIds(command: string, params: Readonly<Record<string, unknown>>): readonly string[] | null {
  const sel = FEATURE_SELECTIONS[command];
  const ids = sel && params[sel.features];
  return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string") : null;
}

/** Whether a join, cut or intersect says which bodies it applies to, by their names or by their steps. */
export function namesTargets(params: Readonly<Record<string, unknown>>): boolean {
  return ["targets", "target_features"].some((k) => Array.isArray(params[k]) && (params[k] as unknown[]).length > 0);
}

/** What is wrong with a command's list of steps, as [pointer, expected, got], by the checks that need no design. */
export function featureParamsError(command: string, params: Readonly<Record<string, unknown>>): [string, string, unknown] | null {
  const sel = FEATURE_SELECTIONS[command];
  const ids = sel && params[sel.features];
  if (!sel || ids === undefined) return null;
  const at = `/${sel.features}`;
  if (!Array.isArray(ids) || !ids.length || ids.length > MAX_FEATURE_REFS || !ids.every((x) => typeof x === "string" && x.length > 0 && x.length <= MAX_ID_CHARS) || new Set(ids).size !== ids.length) return [at, `a list of 1 to ${MAX_FEATURE_REFS} step ids, each once (every body each step makes or changes)`, ids];
  if (sel.features === "target_features" && command !== "solid.emboss" && (params["operation"] ?? "new") === "new") return [at, "absent for a new body (it names what a join, cut or intersect applies to)", ids];
  if (command === "solid.emboss" && params["face"] !== undefined) return [at, "absent with a face: an emboss on a face changes the face's body only", ids];
  if (command === "solid.move" && params["copy"] === true) return [at, "absent for a copy: each copy is a step of its own, so their number can't follow a step's bodies; list the bodies to copy", ids];
  return null;
}

/** Where a component stood when a move that lists steps landed (cadops motionDecision, `decided.feature_frames`): for all
 *  bodies there, for those of one listed step (`feature`), or for one body; null for the identity. */
export interface FeatureFrame {
  readonly component?: string;
  readonly feature?: string;
  readonly body?: string;
  readonly frame?: unknown;
}

/** The bodies a step took from one of the steps it lists. */
export interface FeatureBodies {
  readonly feature: string;
  readonly bodies: readonly { readonly name: string; readonly maker: string }[];
}

/** Whether a step of `command` can make or change a body: a solid, surface or mesh tool, an import, a mirrored part's
 *  body, an extension's step. A remove leaves none (upstream FeatureKind::can_supply_bodies). */
export function canHaveBodies(command: string): boolean {
  return (command !== "solid.remove" && /^(solid|surface|mesh)\.|\//.test(command)) || command === "file.import_body" || command === "file.import_mesh" || command === "file.insert_step" || command === "file.insert_mesh" || command === "file.import_design_body" || command === "component.insert_design" || command === "component.mirror.body";
}

/** Each owner's generated steps, and each split's further pieces, in log order. */
export function generatedBy(steps: readonly FoldedStep[]): ReadonlyMap<string, readonly FoldedStep[]> {
  const out = new Map<string, FoldedStep[]>();
  for (const s of steps) {
    const owner = bodiesOwner(s);
    if (owner !== undefined) out.set(owner, [...(out.get(owner) ?? []), s]);
  }
  return out;
}
