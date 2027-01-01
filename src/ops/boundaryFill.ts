// The cells that solids and planes close in, for solid.boundary_fill. Ported from solidcraft at
// ca999a7d371d45aae4e5380d6d927442a1d949fd (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md):
// crates/doc/src/eval.rs (BoundaryFill). Upstream fills two points of one cell with the same solid twice; here the second
// is refused.

import { dot, sub, unit } from "../geom/vec3.js";
import type { Kernel } from "../kernel/kernel.js";
import { KernelFailure, type Body, type RoledBody, type Topology, type Vec3 } from "../kernel/types.js";
import { rolesThrough } from "./bodyMotion.js";
import { roleParts } from "./roles.js";

export interface Cell {
  readonly body: Body;
  /** Its faces as `cell<n>:<the tool's face>`, or `cell<n>:plane<k>` along a plane. */
  readonly topology: Topology;
}

interface FillTool extends RoledBody {
  readonly name: string;
}

const at = (p: Vec3) => `(${p.map((x) => Number(x.toFixed(6))).join(", ")})`;
const byIndex = (t: Topology): string[] => {
  const out: string[] = [];
  for (const f of t.faces) out[f.index] = f.role;
  return out;
};

/** The cell round each of `points`: inside the tools that hold it and outside the others, on its side of every plane. */
export function filledCells(kernel: Kernel, tools: readonly FillTool[], planes: readonly { readonly origin: Vec3; readonly normal: Vec3 }[], points: readonly Vec3[]): Cell[] {
  const refuse = (why: string, k: number) => new KernelFailure("boundary fill", why, `cell ${k + 1}`);
  const spans = tools.map((t) => kernel.take({ op: "measure", body: t.body }).bbox);
  // With planes a cell may hold no body at all (the bore of an open tube): it is cut from a box larger than everything, and
  // one that reaches near the box's sides is open.
  const low = [0, 1, 2].map((i) => Math.min(...spans.map((b) => b.min[i]!), ...points.map((p) => p[i]!))), high = [0, 1, 2].map((i) => Math.max(...spans.map((b) => b.max[i]!), ...points.map((p) => p[i]!)));
  const margin = Math.hypot(...high.map((x, i) => x - low[i]!)) / 2 + 1;
  const wholeBox = (): RoledBody => {
    const made = kernel.take({ op: "primitive", solid: { kind: "box", size: high.map((x, i) => x - low[i]! + 2 * margin) as unknown as Vec3 }, frame: { origin: low.map((x) => x - margin) as unknown as Vec3, xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] } });
    return { body: made.body, faceRoles: byIndex(made.topology) };
  };
  const where = tools.map((t) => kernel.take({ op: "where", body: t.body, points: [...points] }));
  const cells: Cell[] = [];
  for (const [k, p] of points.entries()) {
    const on = where.findIndex((w) => w[k] === "on");
    if (on >= 0) throw refuse(`the point ${at(p)} lies on a face of ${tools[on]!.name}: Boundary Fill cell points must be away from tool boundaries`, k);
    const sides = planes.map((f) => dot(sub(p, f.origin), unit(f.normal)));
    if (sides.some((d) => Math.abs(d) <= 1e-7 * (1 + margin))) throw refuse(`the point ${at(p)} lies on a plane: Boundary Fill cell points must be away from tool planes`, k);
    const inside = tools.filter((_, i) => where[i]![k] === "in"), outside = tools.filter((_, i) => where[i]![k] === "out");
    if (!inside.length && !planes.length) throw refuse(`the point ${at(p)} is outside every tool: no enclosed cell there`, k);
    const twin = cells.findIndex((c) => kernel.take({ op: "holds", body: c.body, at: p }));
    if (twin >= 0) throw refuse(`the points ${at(points[twin]!)} and ${at(p)} lie in one cell: name each cell once`, k);
    let now: { body: Body; topology: Topology } | null = null;
    const held = (): RoledBody => (now ? { body: now.body, faceRoles: byIndex(now.topology) } : (inside[0] ?? wholeBox()));
    const apply = (operation: "intersect" | "cut", by: readonly RoledBody[]) => {
      const made = kernel.take({ op: "boolean", operation, target: held(), tools: [...by] });
      if (!made.body) throw refuse("a cell came out empty", k);
      now = { body: made.body, topology: made.topology };
    };
    // An intersect takes its tools for one body, so each goes by itself.
    for (const t of inside.slice(1)) apply("intersect", [t]);
    const near = outside.filter((t) => kernel.take({ op: "meets", a: held().body, b: t.body }));
    if (near.length) apply("cut", near);
    if (planes.length) {
      const start = held(), source = now ?? { body: start.body, topology: rolled(kernel, start) };
      const { lumps, edges } = kernel.take({ op: "split", source, cuts: planes.map((f, i) => ({ tool: { kind: "plane" as const, origin: f.origin, normal: f.normal }, role: `plane${i + 1}`, refusal: null })) });
      const key = sides.map((d) => (d > 0 ? "+" : "-")).join("");
      const mine = lumps.find((l) => l.key === key && kernel.take({ op: "holds", body: l.body, at: p }));
      if (!mine) throw refuse(`the point ${at(p)} is not inside a cell the tools and planes enclose`, k);
      now = kernel.take({ op: "joinLumps", lumps: [{ body: mine.body, faceRoles: mine.faceRoles }], edges });
      const box = kernel.take({ op: "measure", body: now.body }).bbox;
      if (box.min.some((x, i) => x < low[i]! - margin / 2) || box.max.some((x, i) => x > high[i]! + margin / 2)) throw refuse(`the point ${at(p)} is in a region the tools and planes leave open: no enclosed cell there`, k);
    }
    // One tool that holds the point alone is the cell, and a body of its own.
    const made = now ?? { body: inside[0]!.body, topology: rolled(kernel, inside[0]!) };
    cells.push({ body: made.body, topology: rolesThrough(made.topology, (role) => roleParts(role).map((r) => `cell${k + 1}:${r}`).join("|")) });
  }
  return cells;
}

/** The kernel's own topology of a body under the names its faces have. */
function rolled(kernel: Kernel, { body, faceRoles }: RoledBody): Topology {
  const t = kernel.take({ op: "topology", body }), by = new Map(t.faces.map((f) => [f.role, faceRoles[f.index] ?? f.role]));
  return rolesThrough(t, (role) => roleParts(role).map((r) => by.get(r) ?? r).join("|"));
}
