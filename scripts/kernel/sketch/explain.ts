// Why the two solvers name other constraints (step KS0 of docs/plans/2026-12-27-occt-kernel-module.md): for every recorded
// solve whose redundant or conflicting constraints differ, each named constraint is taken out and the sketch solved again.
//
//   node --import tsx scripts/kernel/sketch/explain.ts <out dir of recordings.ts or of the tests> [--build solidcore|plain]
//
// A constraint is redundant in full when the sketch has the same degrees of freedom without it, and in part when it has more
// although one of its equations was implied. Constraints conflict when what is left without them solves.

import fs from "node:fs";
import path from "node:path";
import { initPlanegcsSolver } from "../../../src/sketch/planegcs.js";
import type { SketchModel } from "../../../src/sketch/model.js";
import type { SketchSolver, SolveOptions } from "../../../src/sketch/solver.js";
import type { Record_ } from "./compare.js";
import { moduleFile, RustSolver, SketchModule } from "./rust-solver.js";

const [dir, ...args] = process.argv.slice(2);
if (!dir) throw new Error("usage: explain.ts <out dir> [--build solidcore|plain]");
const build = (args[args.indexOf("--build") + 1] as "solidcore" | "plain" | undefined) ?? "solidcore";
const planegcs = await initPlanegcsSolver(), rust = new RustSolver(SketchModule.load(moduleFile(build)));
const records = new Map<string, Record_>();
for (const f of fs.readdirSync(dir).filter((f) => f.startsWith("solves."))) {
  for (const line of fs.readFileSync(path.join(dir, f), "utf8").split("\n")) {
    if (!line) continue;
    const r = JSON.parse(line) as Record_;
    if (r.call === "solve" && r.model && (r.differs.includes("redundant") || r.differs.includes("conflicting"))) records.set(r.input, r);
  }
}

const without = (m: SketchModel, ids: readonly string[]): SketchModel => ({ ...structuredClone(m), constraints: structuredClone(m.constraints.filter((c) => !ids.includes(c.id))) });
const dof = (solver: SketchSolver, m: SketchModel, o: SolveOptions): number | null => {
  const r = solver.solve(m, o);
  return r.status === "ok" ? r.dof : null;
};
const kindOf = (m: SketchModel, id: string) => m.constraints.find((c) => c.id === id)?.kind.kind ?? (m.curves.some((c) => c.id === id) ? "its own arc or ellipse" : "?");

const count = new Map<string, { calls: number; kinds: Set<string>; first: string }>();
const add = (what: string, r: Record_, kinds: readonly string[]) => {
  const c = count.get(what) ?? { calls: 0, kinds: new Set(), first: `${r.where} #${r.n} ${r.input}` };
  c.calls++;
  kinds.forEach((k) => c.kinds.add(k));
  count.set(what, c);
};
for (const r of records.values()) {
  const m = r.model!, options = r.options ? (JSON.parse(r.options) as SolveOptions) : {};
  const held = options.hold?.length || options.holdRadii?.length ? ", with points held" : "";
  const red = r.ids?.["redundant"], con = r.ids?.["conflicting"];
  if (red) {
    for (const who of ["planegcs", "rust"] as const) {
      for (const id of red[who]) {
        const base = { planegcs: r.planegcs!.report!.dof, rust: r.rust!.report!.dof };
        const frees = (["planegcs", "rust"] as const).map((s) => {
          const d = dof(s === "rust" ? rust : planegcs, without(m, [id]), options);
          return d === null ? "?" : d === base[s] ? "none" : d > base[s] ? "some" : "fewer";
        });
        add(`redundant, only ${who} names it${held}: taking it out frees ${frees[0] === frees[1] ? frees[0] : `${frees[0]} by PlaneGCS, ${frees[1]} by Rust`}`, r, [kindOf(m, id)]);
      }
    }
  }
  if (con) {
    const named = { planegcs: r.planegcs!.report!.conflicting, rust: r.rust!.report!.conflicting };
    const solves = (ids: readonly string[]) => ids.length > 0 && dof(rust, without(m, ids), options) !== null;
    const inside = named.rust.every((id) => named.planegcs.includes(id));
    add(`conflicting${held}: Rust names ${named.rust.length === 0 ? "none" : inside ? "some of PlaneGCS's" : named.planegcs.every((id) => named.rust.includes(id)) ? "PlaneGCS's and more" : "others"}; without them the rest solves: PlaneGCS's ${solves(named.planegcs) ? "yes" : "no"}, Rust's ${solves(named.rust) ? "yes" : "no"}`, r, [...con.planegcs, ...con.rust].map((id) => kindOf(m, id)));
  }
}
console.log(`${records.size} different inputs`);
for (const [what, c] of [...count].sort((a, b) => b[1].calls - a[1].calls)) console.log(`${String(c.calls).padStart(5)}  ${what}\n         ${[...c.kinds].sort().join(", ")}; first ${c.first}`);
