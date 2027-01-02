// The continuity checks a session has run, for view.status_details: the answer of each inspect.continuity as it was given,
// with the bodies it was given about, so that a later look can say whether it still holds. No part of the design and not
// saved with it; a read on a copy keeps nothing.

import type { Body } from "../../kernel/types.js";
import type { Mat34 } from "../../geom/placement.js";
import { worldBodies, type WorldBody } from "../worldBodies.js";
import { samePath } from "../occurrences.js";
import type { ReadContext } from "../registry.js";
import type { ContinuityResult } from "../commands/inspect.faces.js";
import { near } from "./looked.js";

/** Evaluations kept at most: the oldest goes first. */
export const MAX_RETAINED = 32;

export interface Retained {
  readonly id: string;
  readonly revision: number;
  readonly params: Readonly<Record<string, unknown>>;
  readonly answer: ContinuityResult;
  /** The bodies measured, by the name they had. */
  readonly bodies: ReadonlyMap<string, { readonly maker: string; readonly path: readonly string[]; readonly own: Body; readonly world: Mat34 }>;
}

/** Keeps what an inspect.continuity answered, as the `n`th evaluation, and returns the id it goes by. The same check of the
 *  same shapes where they were is the evaluation there is already. */
export function retain(all: Retained[], n: number, params: Record<string, unknown>, answer: ContinuityResult, doc: Pick<ReadContext, "state" | "replayer" | "revision">): string {
  const world = worldBodies(doc.state, doc.replayer);
  const bodies = new Map(answer.bodies.flatMap(({ body }) => {
    const w = world.get(body);
    return w ? [[body, { maker: w.maker, path: w.path, own: w.own, world: w.world }] as const] : [];
  }));
  const asked = JSON.stringify(params);
  const same = all.find((r) => r.bodies.size === bodies.size && JSON.stringify(r.params) === asked && [...bodies].every(([name, b]) => { const was = r.bodies.get(name); return was !== undefined && was.maker === b.maker && samePath(was.path, b.path) && was.own === b.own && near(was.world, b.world); }));
  if (same) return same.id;
  all.push({ id: `continuity-${n}`, revision: doc.revision, params: structuredClone(params), answer: structuredClone(answer), bodies });
  all.splice(0, Math.max(0, all.length - MAX_RETAINED));
  return `continuity-${n}`;
}

type BodyStatus = "same" | "moved" | "changed" | "gone";

export function retainedRows(doc: ReadContext, p: { readonly evaluation?: string; readonly body?: string; readonly only?: readonly string[] }) {
  const world = [...worldBodies(doc.state, doc.replayer).values()];
  return doc.retained.filter((r) => (p.evaluation === undefined || r.id === p.evaluation) && (p.body === undefined || r.bodies.has(p.body))).reverse().map((r) => {
    const named = Array.isArray(r.params["edges"]), only = p.only ?? ["curvature_jump", "sharp", "gap"];
    const bodies = r.answer.bodies.filter((b) => p.body === undefined || b.body === p.body).map((b) => {
      const was = r.bodies.get(b.body), now: WorldBody | undefined = was && world.find((w) => w.maker === was.maker && samePath(w.path, was.path));
      // The kernel's own shape, which an undo and a redo bring back as it was: another one may be equal, which nothing here proves.
      const status: BodyStatus = !was || !now ? "gone" : now.own !== was.own ? "changed" : near(now.world, was.world) ? "same" : "moved";
      const count = (v: string) => b.edges.filter((e) => e.verdict === v).length;
      return { body: b.body, status, ...(now && now.name !== b.body ? { now: now.name } : {}), coverage: named ? ("the edges named" as const) : ("every edge" as const), summary: { edges: b.edges.length, smooth: count("smooth"), curvature_jump: count("curvature_jump"), sharp: count("sharp"), gap: count("gap"), skipped: b.skipped } };
    });
    const sound = bodies.filter((b) => b.status === "same" || b.status === "moved").length;
    return {
      evaluation: r.id,
      revision: r.revision,
      status: sound === bodies.length ? ("applies" as const) : sound ? ("partly" as const) : ("outdated" as const),
      params: structuredClone(r.params) as Record<string, unknown>,
      samples: r.answer.samples,
      tolerances: { ...r.answer.tolerances } as Record<string, unknown>,
      sampling: r.answer.sampling,
      bodies,
      ...(p.evaluation !== undefined ? { edges: r.answer.bodies.filter((b) => p.body === undefined || b.body === p.body).flatMap((b) => b.edges.filter((e) => only.includes(e.verdict)).map((e) => ({ body: b.body, ...structuredClone(e) }) as Record<string, unknown>)) } : {}),
    };
  });
}
