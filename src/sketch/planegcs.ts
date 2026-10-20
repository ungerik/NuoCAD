// PlanegcsSolver: the SketchSolver seam over @salusoft89/planegcs (FreeCAD's planegcs compiled to WASM,
// LGPL, loaded as a module; accepted by docs/design.md). Gate decision uc2b: this is the first solver;
// solidcraft's LM solver is ported later as a second one.

import { DebugMode, GcsWrapper, init_planegcs_module } from "@salusoft89/planegcs";
import type { SketchModel } from "./model.js";
import type { SketchSolver, SolveReport } from "./solver.js";

type Primitive = Record<string, unknown> & { id: string; type: string };

let modulePromise: Promise<unknown> | null = null;

/** A browser bundle passes `locateFile` with the wasm URL its bundler emitted. */
export async function initPlanegcsSolver(options?: { locateFile?: (file: string) => string }): Promise<PlanegcsSolver> {
  if (!modulePromise) modulePromise = options ? init_planegcs_module(options as never) : init_planegcs_module();
  const mod = (await modulePromise) as { GcsSystem: new () => unknown };
  return new PlanegcsSolver(mod);
}

export class PlanegcsSolver implements SketchSolver {
  constructor(private readonly mod: { GcsSystem: new () => unknown }) {}

  solve(model: SketchModel): SolveReport {
    const known = new Set([...model.points.map((p) => p.id), ...model.curves.map((c) => c.id)]);
    const prims: Primitive[] = [];
    for (const p of model.points) prims.push({ id: p.id, type: "point", x: p.pos[0], y: p.pos[1], fixed: p.fixed });
    for (const c of model.curves) prims.push({ id: c.id, type: "line", p1_id: c.start, p2_id: c.end });
    for (const c of model.constraints) {
      const k = c.kind;
      const need = (id: string) => {
        if (!known.has(id)) throw new RangeError(`constraint ${c.id} references unknown entity ${id}`);
      };
      switch (k.kind) {
        case "horizontal": need(k.curve); prims.push({ id: c.id, type: "horizontal_l", l_id: k.curve, driving: !c.driven }); break;
        case "vertical": need(k.curve); prims.push({ id: c.id, type: "vertical_l", l_id: k.curve, driving: !c.driven }); break;
        case "coincident": need(k.a); need(k.b); prims.push({ id: c.id, type: "p2p_coincident", p1_id: k.a, p2_id: k.b, driving: !c.driven }); break;
        case "distance": need(k.a); need(k.b); prims.push({ id: c.id, type: "p2p_distance", p1_id: k.a, p2_id: k.b, distance: k.value, driving: !c.driven }); break;
        case "fix":
          need(k.point);
          prims.push({ id: `${c.id}.x`, type: "coordinate_x", p_id: k.point, x: k.at[0], driving: !c.driven });
          prims.push({ id: `${c.id}.y`, type: "coordinate_y", p_id: k.point, y: k.at[1], driving: !c.driven });
          break;
      }
    }
    const system = new this.mod.GcsSystem() as { dof: () => number };
    const gcs = new GcsWrapper(system as never);
    gcs.debug_mode = DebugMode.NoDebug; // FreeCAD's solver prints to stdout otherwise, which a stdio host cannot afford
    try {
      gcs.push_primitives_and_params(prims as never);
      const status = gcs.solve();
      const conflicting = (gcs.get_gcs_conflicting_constraints() as unknown as string[]).map(String);
      const redundant = (gcs.get_gcs_redundant_constraints() as unknown as string[]).map(String);
      const ok = status === 0 && conflicting.length === 0;
      if (ok) {
        gcs.apply_solution();
        const solved = gcs.sketch_index.get_primitives() as unknown as Primitive[];
        for (const s of solved) {
          if (s.type !== "point") continue;
          const p = model.points.find((x) => x.id === s.id);
          if (p) p.pos = [s.x as number, s.y as number];
        }
      }
      return { status: ok ? "ok" : "failed", dof: ok ? system.dof() : -1, redundant: dedupe(redundant), conflicting: dedupe(conflicting), solver: "planegcs" };
    } finally {
      gcs.destroy_gcs_module();
    }
  }
}

function dedupe(ids: string[]): string[] {
  return [...new Set(ids.map((i) => i.replace(/\.(x|y)$/, "")))];
}
