// What component.paste_new reads off the design before it copies a component (step PN2 of "Paste New of moved work, as
// upstream" in docs/plans/2026-11-18-extensions-mesh-assemblies.md; upstream crates/engine/src/cmd/component_clone.rs
// and component_clone_external.rs at b01cd951): where bodies moved between components, which copied steps change a
// body outside the copy, and what the copy still uses outside (upstream's `notices`).

import { ROOT_COMPONENT, type Folded, type FoldedStep } from "../log/document.js";
import type { ReplayState } from "./replay.js";

/** One body moved by a `component.move_bodies` step that built: the body (by the step that made it, and its name in
 *  the move's params), the component it was in just before the move, and the one it went to. */
export interface BodyMove {
  readonly step: FoldedStep;
  /** The move's place in the log (its index in `folded.steps`). */
  readonly index: number;
  readonly maker: string;
  readonly name: string;
  readonly from: string;
  readonly to: string;
}

/**
 * Every body moved between components, in log order, with the component it left. A body starts in the component its
 * maker was logged in; a `component.move_features` of its maker takes it along (replay.ts moves the bodies of moved
 * features), and a `component.move_bodies` moves it by its recorded maker. A move that recorded no makers (an old log)
 * is not followed: the copy's last check (`Assigned-out bodies`) still finds such a body outside.
 */
export function bodyMovesOf(folded: Folded, state: ReplayState, live: (s: FoldedStep) => boolean): BodyMove[] {
  const built = new Set(state.steps.filter((r) => r.status === "ok").map((r) => r.stepId));
  const logged = new Map(folded.steps.map((s) => [s.stepId, s.component ?? ROOT_COMPONENT]));
  const at = new Map<string, string>();
  const out: BodyMove[] = [];
  folded.steps.forEach((s, index) => {
    if ((s.command !== "component.move_bodies" && s.command !== "component.move_features") || !live(s) || !built.has(s.stepId)) return;
    const dest = typeof s.params["component"] === "string" ? s.params["component"] : (s.component ?? ROOT_COMPONENT);
    if (s.command === "component.move_features") {
      for (const f of Array.isArray(s.params["features"]) ? s.params["features"] : []) if (typeof f === "string") at.set(f, dest);
      return;
    }
    const makers = Array.isArray(s.decided?.["bodies"]) ? (s.decided["bodies"] as unknown[]) : [];
    const names = Array.isArray(s.params["bodies"]) ? (s.params["bodies"] as unknown[]) : [];
    makers.forEach((m, i) => {
      if (typeof m !== "string") return;
      out.push({ step: s, index, maker: m, name: String(names[i] ?? m), from: at.get(m) ?? logged.get(m) ?? ROOT_COMPONENT, to: dest });
      at.set(m, dest);
    });
  });
  return out;
}

/** A copied step that changes or removes a body made outside the copy, as the design built it: upstream refuses the
 *  copy (cc 2001, 2004) since its copy would change the original's body again. */
export interface SourceChange {
  readonly step: string;
  readonly maker: string;
  readonly kind: "modify" | "remove";
}

/** The first copied step (in `copied`, log order) that changed or removed a body whose maker is not copied: the bodies
 *  it built (StepResult.bodies, or the body ReplayState.makerOf names) and the ones it consumed (consumedBy). */
export function sourceChangeOf(copied: readonly string[], isCopied: (id: string) => boolean, state: ReplayState): SourceChange | null {
  const byStep = new Map(state.steps.map((r) => [r.stepId, r]));
  const consumed = new Map<string, string[]>();
  for (const [maker, by] of state.consumedBy) consumed.set(by, [...(consumed.get(by) ?? []), maker]);
  for (const id of copied) {
    const changed = new Set<string>();
    for (const part of byStep.get(id)?.bodies ?? []) changed.add(part.maker);
    const maker = state.makerOf.get(id);
    if (maker !== undefined) changed.add(maker);
    for (const m of changed) if (m !== id && !isCopied(m)) return { step: id, maker: m, kind: "modify" };
    for (const m of consumed.get(id) ?? []) if (m !== id && !isCopied(m)) return { step: id, maker: m, kind: "remove" };
  }
  return null;
}

/** One reference a copied step keeps to the outside: upstream's notice text, and the copy's step and the outside id. */
export interface Retained {
  readonly what: string;
  readonly step: string;
  readonly target: string;
}

const BODY_KEYS = ["target", "targets", "tools", "bodies"] as const;

/**
 * What the copy still uses outside, one per reference, in upstream's words (cc 1670-1830): a face, edge or corner of a
 * body outside, and a sketch plane on one ("… retains external exact face attachment to <body> (producer <step>)"); a
 * sketch's link to a body or sketch outside ("… retains external linked body <body>", "… linked sketch <sketch>"); a
 * sketch outside a solid step builds from ("… retains an external sketch reference to <sketch>"); a body outside a step
 * names ("… retains external linked body <body>"); any other step outside ("… retains external feature reference
 * <step>"). `steps` are the original steps copied, `fresh` their copies' ids; `labelOf` names a step as the timeline
 * does (the copy's ids after landing, the original's for the outside).
 */
export function retainedOf(steps: readonly FoldedStep[], fresh: ReadonlyMap<string, string>, root: string, folded: Folded, state: ReplayState, labelOf: (id: string) => string): Retained[] {
  const byId = new Map(folded.steps.map((s) => [s.stepId, s]));
  const outside = (id: unknown): id is string => typeof id === "string" && byId.has(id) && !fresh.has(id);
  const bodyName = (maker: string): string => {
    for (const [name, b] of state.bodies) if (b.maker === maker) return name;
    return state.steps.find((r) => r.stepId === maker)?.bodyName ?? labelOf(maker);
  };
  // The body a step's faces are on: the body its result names (a join's target), else the one it made.
  const bodyOfStep = (id: string): string => bodyName(state.makerOf.get(id) ?? id);
  const out: Retained[] = [];
  const seen = new Set<string>();
  for (const s of steps) {
    if (s.stepId === root || s.command === "component.create") continue;
    const copy = fresh.get(s.stepId)!;
    const sketchLevel = s.command.startsWith("sketch.") && s.command !== "sketch.create";
    const label = sketchLevel && typeof s.params["sketch"] === "string" && fresh.has(s.params["sketch"]) ? labelOf(fresh.get(s.params["sketch"])!) : labelOf(copy);
    const covered = new Set<string>();
    const add = (target: string, what: string) => {
      covered.add(target);
      const text = `${label} ${what}`;
      if (seen.has(text)) return;
      seen.add(text);
      out.push({ what: text, step: copy, target });
    };
    const reference = (id: string, entity: boolean) => {
      const target = byId.get(id)!;
      if (target.command === "sketch.create") add(id, sketchLevel ? `retains external linked sketch ${labelOf(id)}` : `retains an external sketch reference to ${labelOf(id)}`);
      else if (entity) add(id, sketchLevel ? `retains external linked body ${bodyOfStep(id)}` : `retains external exact face attachment to ${bodyOfStep(id)} (producer ${labelOf(id)})`);
      else add(id, `retains external feature reference ${labelOf(id)}`);
    };
    // Entity references ({step, role} or {step, index}, a fillet's {all: step}) and sketches, wherever they sit.
    const walk = (v: unknown): void => {
      if (Array.isArray(v)) return v.forEach(walk);
      if (v === null || typeof v !== "object") return;
      const o = v as Record<string, unknown>;
      if (outside(o["step"])) reference(o["step"], true);
      if (s.command === "solid.fillet" && outside(o["all"])) reference(o["all"], true);
      for (const x of Object.values(o)) walk(x);
    };
    walk(s.params);
    if (outside(s.params["sketch"])) reference(s.params["sketch"], false);
    // Bodies named: by the makers the step recorded, else by their names.
    for (const key of BODY_KEYS) {
      const recorded = s.decided?.[key];
      const makers = Array.isArray(recorded) ? recorded : typeof recorded === "string" ? [recorded] : null;
      if (makers) {
        for (const m of makers) if (outside(m)) add(m, `retains external linked body ${bodyName(m)}`);
        continue;
      }
      const named = s.params[key];
      for (const n of Array.isArray(named) ? named : [named]) {
        const b = typeof n === "string" ? state.bodies.get(n) : undefined;
        if (b && outside(b.maker)) add(b.maker, `retains external linked body ${n}`);
      }
    }
    // Any other step id outside, in the params or what the step recorded.
    const rest = (v: unknown): void => {
      if (typeof v === "string") {
        if (outside(v) && !covered.has(v)) reference(v, false);
      } else if (Array.isArray(v)) v.forEach(rest);
      else if (v !== null && typeof v === "object") Object.values(v).forEach(rest);
    };
    rest(s.params);
    rest(s.decided);
  }
  return out;
}
