// What component.paste_new reads off the design before it copies a component (step PN2 of "Paste New of moved work, as
// upstream" in docs/plans/2026-11-18-extensions-mesh-assemblies.md; upstream crates/engine/src/cmd/component_clone.rs
// and component_clone_external.rs at b01cd951): where bodies moved between components, which copied steps change a
// body outside the copy, and what the copy still uses outside (upstream's `notices`).

import { ROOT_COMPONENT, type Folded, type FoldedStep } from "../log/document.js";
import type { Body, Topology, Vec3 } from "../kernel/types.js";
import type { ReplayState, StepPart } from "./replay.js";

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
 * does (the copy's ids after landing, the original's for the outside). `inCopy`: steps outside whose references the copy
 * no longer keeps (a frozen body's maker, and the producers rebindOnSnapshots gave the snapshot's faces).
 */
export function retainedOf(steps: readonly FoldedStep[], fresh: ReadonlyMap<string, string>, root: string, folded: Folded, state: ReplayState, labelOf: (id: string) => string, inCopy: ReadonlySet<string> = new Set()): Retained[] {
  const byId = new Map(folded.steps.map((s) => [s.stepId, s]));
  const outside = (id: unknown): id is string => typeof id === "string" && byId.has(id) && !fresh.has(id) && !inCopy.has(id);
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

/** The reads rebinding needs (Replayer.facesAtPoint, .pointInFace and .faceNormal). */
export interface SnapshotReads {
  facesAtPoint(body: Body, at: Vec3): number[];
  pointInFace(body: Body, index: number): Vec3 | null;
  faceNormal(body: Body, index: number): Vec3 | null;
}

/** Which of a body's lists a reference names, by the key it sits under: a sketch plane's or a hole's `face`, a fillet's
 *  `edges`, a link's `edge` or `vertex`. */
const REF_KINDS: Readonly<Record<string, "faces" | "edges" | "vertices" | "body">> = { face: "faces", faces: "faces", edge: "edges", edges: "edges", vertex: "vertices", vertices: "vertices", body: "body" };

/** How far two points may lie apart and be one place: a STEP file written and read again moves them by about 1e-13 mm. */
const SAME_POINT_MM = 1e-6;

const apart = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** A role without the `#<n>` that tells apart entities between the same faces. */
const unnumbered = (role: string) => role.replace(/#\d+$/, "");

/** What rebindRefs reads and decides with. */
export interface Rebinding {
  /** The original's steps as they built their bodies (ReplayState.parts). */
  readonly original: ReadonlyMap<string, readonly StepPart[]>;
  /** The copy's steps as built so far (the state after the last step the copy landed). */
  readonly current: () => ReadonlyMap<string, readonly StepPart[]>;
  /** The copy's step a reference to `producer` (naming `role`, when it does) is to be found on, and the copy's maker of
   *  the body it names, or undefined to leave the reference as it is: a frozen body's import for a producer outside the
   *  copy, a copied producer whose role names the frozen body's faces by the original's ids. */
  readonly target: (producer: string, role: string | undefined, part: StepPart | undefined) => { readonly step: string; readonly maker: string } | undefined;
  readonly reads: SnapshotReads;
  readonly labelOf: (id: string) => string;
  /** Each original producer a reference was rebound from. */
  readonly rebound: Set<string>;
}

/**
 * `v` (a copied step's params or record) with each reference `target` sends elsewhere given the entity there that stands
 * where the original stood (upstream's rebinding of anchors on frozen bodies, cc 1847-1921, which names the snapshot's
 * faces by the STEP entities they were written from; the kernel's reader keeps no entity, so NuoCAD finds each by its
 * place): a `{step, role}` or `{step, index}` is read where its producer built it (a face by a point inside it, an edge
 * by its midpoint, a corner by its point, as replay reads them) and found on the target's body, a frozen body's import
 * naming its faces `f1`, `f2`… in the file's order, its edges and corners by them. A fillet's `{all: <producer>}` and a
 * body reference `{step}` take the target's step. A reference the target does not hold (the place is on no face of it,
 * or on two) is the error.
 */
export function rebindRefs(v: unknown, r: Rebinding): { value: unknown } | { error: string } {
  let error: string | null = null;
  const refAt = (o: Record<string, unknown>, hint: "faces" | "edges" | "vertices" | "body" | undefined): Record<string, unknown> => {
    const producer = o["step"] as string;
    const ps = r.original.get(producer);
    if (!ps?.length) return o;
    const role = typeof o["role"] === "string" ? o["role"] : undefined;
    const index = typeof o["index"] === "number" ? o["index"] : undefined;
    if (role === undefined && index === undefined) {
      const to = hint === undefined || hint === "body" ? r.target(producer, undefined, ps[0]) : undefined;
      if (!to) return o;
      r.rebound.add(producer);
      return { ...o, step: to.step };
    }
    const kinds = hint && hint !== "body" ? [hint] : (["faces", "edges", "vertices"] as const);
    let kind: "faces" | "edges" | "vertices" | undefined;
    let part: StepPart | undefined;
    if (index === undefined || kinds.length === 1) {
      for (const k of kinds) {
        part = ps.find((x) => (x.topology[k] ?? []).some((i) => (role !== undefined ? i.role === role : i.index === index)));
        if (part) {
          kind = k;
          break;
        }
      }
    }
    const to = r.target(producer, role, part ?? ps[0]);
    if (!to) return o;
    const what = `${role ?? `#${index}`} of ${r.labelOf(producer)}`;
    if (!part || !kind) {
      error ??= `the reference ${what} names no ${index !== undefined ? "face, edge or corner it can tell (an index outside a face, edges or vertex key)" : "face, edge or corner of it"}`;
      return o;
    }
    const there = r.current().get(to.step)?.find((x) => x.maker === to.maker);
    let found: string | undefined;
    if (there && kind === "faces") {
      const info = part.topology.faces.find((f) => (role !== undefined ? f.role === role : f.index === index))!;
      const at = r.reads.pointInFace(part.body, info.index - part.faceOffset) ?? info.center;
      const hits = r.reads.facesAtPoint(there.body, at);
      // A flat face a step covered the point of (a boss joined over it) is the one face in the same plane, facing the
      // same way, as replay's locateFace finds it.
      const own = hits.length ? hits : there.topology.faces.flatMap((f) => {
        const k = f.index - there.faceOffset;
        const n = r.reads.faceNormal(there.body, k);
        const q = n && r.reads.pointInFace(there.body, k);
        return n && q && n[0] * info.normal[0] + n[1] * info.normal[1] + n[2] * info.normal[2] > 1 - 1e-9 && Math.abs((q[0] - at[0]) * n[0] + (q[1] - at[1]) * n[1] + (q[2] - at[2]) * n[2]) < SAME_POINT_MM ? [k] : [];
      });
      if (own.length === 1) found = there.topology.faces.find((f) => f.index === own[0]! + there.faceOffset)?.role;
    } else if (there && kind === "edges") {
      const info = part.topology.edges.find((e) => (role !== undefined ? e.role === role : e.index === index))!;
      const near = there.topology.edges.filter((e) => apart(e.midpoint, info.midpoint) < SAME_POINT_MM);
      if (near.length === 1) found = near[0]!.role;
      else {
        // An edge another step made shorter keeps its two faces: the one edge between the faces at its midpoint.
        const faces = r.reads.facesAtPoint(there.body, info.midpoint).map((k) => there.topology.faces.find((f) => f.index === k + there.faceOffset)?.role);
        if (faces.length === 2 && faces.every((f) => f !== undefined)) {
          const between = [...faces].sort().join("|");
          found = there.topology.edges.filter((e) => unnumbered(e.role) === between).sort((a, b) => apart(a.midpoint, info.midpoint) - apart(b.midpoint, info.midpoint))[0]?.role;
        }
      }
    } else if (there) {
      const info = (part.topology.vertices ?? []).find((x) => (role !== undefined ? x.role === role : x.index === index))!;
      const near = (there.topology.vertices ?? []).filter((x) => apart(x.point, info.point) < SAME_POINT_MM);
      if (near.length === 1) found = near[0]!.role;
    }
    if (found === undefined) {
      error ??= `${kind === "faces" ? "face" : kind === "edges" ? "edge" : "corner"} ${what} is not on the copy's ${part.name}${there ? "" : " (its step did not build)"}`;
      return o;
    }
    r.rebound.add(producer);
    const { index: _i, ...rest } = o;
    void _i;
    return { ...rest, step: to.step, role: found };
  };
  const walk = (x: unknown, hint: "faces" | "edges" | "vertices" | "body" | undefined): unknown => {
    if (Array.isArray(x)) return x.map((y) => walk(y, hint));
    if (x === null || typeof x !== "object") return x;
    const o = x as Record<string, unknown>;
    const keys = Object.keys(o);
    if (typeof o["step"] === "string" && keys.every((k) => k === "step" || k === "role" || k === "index")) return refAt(o, hint);
    if (keys.length === 1 && typeof o["all"] === "string") {
      const ps = r.original.get(o["all"]);
      const to = ps?.length ? r.target(o["all"], undefined, ps[0]) : undefined;
      if (!to) return o;
      r.rebound.add(o["all"]);
      return { all: to.step };
    }
    return Object.fromEntries(Object.entries(o).map(([k, y]) => [k, walk(y, REF_KINDS[k])]));
  };
  const value = walk(v, undefined);
  return error !== null ? { error } : { value };
}

/** Step ids (ULIDs) inside a string: a role names the faces of the steps that made them (`<maker>:<step>:side:c1`). */
export const STEP_IDS_IN = /(?<![0-9A-Z])[0-9A-HJKMNP-TV-Z]{26}(?![0-9A-Z])/g;
