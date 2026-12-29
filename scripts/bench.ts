#!/usr/bin/env -S node --import tsx
// How long the things a person does by hand take, through the same runtime the app's worker runs (src/runtime/runtime.ts),
// each answer copied as posting it to the page copies it: drawing and dragging in a sketch, changing a dimension, a
// parameter or an early step, a live preview, clearances, opening a design; and what the page does on every pointer move:
// what is under the pointer, and what a sketch point snaps to. Prints the median of each in ms.
//
//   node --import tsx scripts/bench.ts [--only sketch,solid,clearance,open,pointer] [--json]
//
// Compare two versions on one machine: run it here and, copied there, in a checkout of the other. bench-sketch-edit.ts
// is the older single number the agent-interface plan's criterion 34 names; bench-startup.ts measures the start.
// NUOCAD_KERNEL=replicad measures the kernel before NuoCAD's module.

import { readFileSync } from "node:fs";
import { initKernel } from "../src/kernel/load-module.js";
import { replicadIfChosen } from "../src/runtime/chosen.js";
import { assetsOf, readProject } from "../src/project/container.js";
import type { OpCall, Response, Snapshot } from "../src/runtime/protocol.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import { pickSketch } from "../src/sketch/geom.js";
import { initSketchSolver } from "../src/sketch/load-solver.js";
import { snapPoint } from "../src/ui/sketch/snap.js";
import { snapCurves } from "../src/ui/sketch/snapCurves.js";
import { HOME } from "../src/ui/viewport/camera.js";
import { pickAt } from "../src/ui/viewport/pick.js";
import { project, syncCamera, view } from "../src/ui/viewport/view.js";

const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1]!.split(",") : null;
const wants = (group: string) => !only || only.includes(group);
const kernel = (await replicadIfChosen()) ?? (await initKernel());
const solver = await initSketchSolver();

const rows: Record<string, { median: number; max: number; n: number }> = {};
function note(name: string, times: number[]): void {
  const s = [...times].sort((a, b) => a - b);
  rows[name] = { median: s[Math.floor(s.length / 2)]!, max: s.at(-1)!, n: s.length };
}

class Design {
  readonly rt = new CadRuntime(kernel, solver);
  revision = 0;
  shown!: Snapshot;
  /** Sends a request as the page does; answers how long it took, the copy to the page included. */
  private ask(req: Parameters<CadRuntime["handle"]>[0]): { r: Response; ms: number } {
    const t0 = performance.now();
    const r = structuredClone(this.rt.handle(structuredClone(req)));
    return { r, ms: performance.now() - t0 };
  }
  do(call: OpCall): { ms: number; step: string } {
    const { r, ms } = this.ask({ kind: "mutate", mutation: { call, intent: "bench", expectedRevision: this.revision } });
    if (r.kind !== "mutated" || !r.ok) throw new Error(`${JSON.stringify(call).slice(0, 200)}: ${JSON.stringify(r).slice(0, 400)}`);
    if (r.result.evaluation.status === "failed") throw new Error(`${JSON.stringify(call).slice(0, 200)}: ${r.result.evaluation.error?.what}`);
    this.revision = r.snapshot.state.revision;
    this.shown = r.snapshot;
    return { ms, step: r.result.feature };
  }
  edit(command: string, params: Record<string, unknown>) {
    return this.do({ op: "sketch.edit", command, params } as unknown as OpCall);
  }
  run(id: string, params: Record<string, unknown>) {
    return this.do({ op: "execute", id, params });
  }
  preview(call: OpCall): number {
    const { r, ms } = this.ask({ kind: "preview", call });
    if (r.kind !== "preview" || !r.ok) throw new Error(JSON.stringify(r).slice(0, 400));
    return ms;
  }
  read(id: string, params: unknown): { ms: number; value: unknown } {
    const { r, ms } = this.ask({ kind: "read", id, params });
    if (r.kind !== "read" || !r.ok) throw new Error(JSON.stringify(r).slice(0, 400));
    return { ms, value: r.value };
  }
}

const times = (n: number, f: (i: number) => number) => Array.from({ length: n }, (_, i) => f(i));

/** A sketch of `n` by `n` rectangles of 20 mm, 30 mm apart, the first with a width. */
function grid(n: number): { d: Design; drawn: number[]; width: string } {
  const d = new Design();
  d.do({ op: "sketch.create", params: { plane: "XY" } });
  const drawn = times(n * n, (i) => {
    const x = 10 + (i % n) * 30, y = 10 + Math.floor(i / n) * 30;
    return d.edit("sketch.rectangle.two_point", { p0: [x, y], p1: [x + 20, y + 20] }).ms;
  });
  return { d, drawn, width: d.edit("sketch.dimension", { entities: ["l1"], value: 20 }).step };
}

/** A sketch with one rectangle or circle, extruded into a body of its own. */
function solid(d: Design, at: [number, number], size: number, height: number | string, name: string, round = false): string {
  d.do({ op: "sketch.create", params: { plane: "XY" } });
  if (round) d.edit("sketch.circle.center", { center: at, radius: size / 2 });
  else d.edit("sketch.rectangle.center", { center: at, corner: [at[0] + size / 2, at[1] + size / 2] });
  d.do({ op: "sketch.finish", params: {} });
  return d.do({ op: "solid.extrude", params: { distance: height, name, operation: "new" } as never }).step;
}

if (wants("sketch")) {
  const { d, drawn, width } = grid(6);
  note("sketch: draw the last of 36 rectangles", drawn.slice(-6));
  note("sketch: drag a corner, one frame", times(15, (i) => d.preview({ op: "sketch.edit", command: "sketch.drag", params: { entity: "p3", from: [30, 30], to: [31 + i * 0.3, 31 + i * 0.2] } } as unknown as OpCall)));
  note("sketch: change a dimension", times(12, (i) => d.do({ op: "amend", stepId: width, params: { value: 21 + i * 0.25 } }).ms));
  note("sketch: preview a dimension's value", times(12, (i) => d.preview({ op: "amend", stepId: width, params: { value: 24 + i * 0.25 } })));
}

if (wants("solid")) {
  const d = new Design();
  d.run("parameters.add", { name: "height", expression: "20 mm" });
  const first = solid(d, [0, 0], 20, "height", "Block 0");
  for (let i = 1; i < 24; i++) solid(d, [(i % 6) * 40, Math.floor(i / 6) * 40], 20, i % 3 ? 20 : "height", `Block ${i}`, i % 2 === 1);
  note("solid: preview an extrude's distance, 24 bodies", times(12, (i) => d.preview({ op: "amend", stepId: first, params: { distance: 20 + i * 0.5 } })));
  note("solid: change a parameter 8 of 24 bodies use", times(10, (i) => d.run("parameters.change", { name: "height", expression: `${22 + i} mm` }).ms));
  note("solid: change the first of 24 bodies", times(10, (i) => d.do({ op: "amend", stepId: first, params: { distance: 30 + i } }).ms));
}

if (wants("clearance")) {
  const d = new Design();
  d.run("parameters.add", { name: "height", expression: "20 mm" });
  for (let i = 0; i < 36; i++) solid(d, [(i % 6) * 21, Math.floor(i / 6) * 21], 20, i === 0 ? "height" : 20, `Part ${i}`, i % 2 === 1);
  note("clearance: 36 parts 1 mm apart, first check", [d.read("inspect.clearance", { clearance: 2 }).ms]);
  note("clearance: the same check again", times(5, () => d.read("inspect.clearance", { clearance: 2 }).ms));
  note("clearance: each part's 3 nearest", [d.read("inspect.clearance", { clearance: 2, nearest: 3 }).ms]);
  note("clearance: after one part changed", times(5, (i) => (d.run("parameters.change", { name: "height", expression: `${21 + i} mm` }), d.read("inspect.clearance", { clearance: 2 }).ms)));
  for (const [a, b] of [[0, 1], [7, 8], [14, 15], [21, 22]] as const) d.run("requirement.clearance", { a: `Part ${a}`, b: `Part ${b}`, min_mm: 0.5, prose: "Parts stay 0.5 mm apart" });
  note("clearance: change a part 4 requirements watch", times(8, (i) => d.run("parameters.change", { name: "height", expression: `${31 + i} mm` }).ms));
}

if (wants("open")) {
  for (const name of ["components", "solid-modeling", "sweeping-and-lofting"]) {
    const p = readProject(new Uint8Array(readFileSync(new URL(`../demos/${name}.nuocad`, import.meta.url))));
    if (!p.ok) throw new Error(p.error.what);
    note(`open: the ${name} demo`, times(3, () => {
      const rt = new CadRuntime(kernel, solver);
      const t0 = performance.now();
      const r = structuredClone(rt.handle({ kind: "open", log: p.project.log, assets: assetsOf(p.project) }));
      if (r.kind !== "opened" || !r.ok) throw new Error(JSON.stringify(r).slice(0, 300));
      return performance.now() - t0;
    }));
  }
}

if (wants("pointer")) {
  // 25 round pegs side by side: curved bodies, with many triangles and edges near the pointer.
  const d = new Design();
  for (let i = 0; i < 25; i++) solid(d, [(i % 5) * 24 - 48, Math.floor(i / 5) * 24 - 48], 20, 10 + i, `Peg ${i}`, true);
  view.width = 1400, view.height = 900;
  view.bounds = { min: [-60, -60, 0], max: [60, 60, 40] };
  syncCamera({ ...HOME, target: [0, 0, 10], distance: 260, perspective: false });
  const meshes = new Map(Object.entries(d.shown.meshes));
  const all = structuredClone(d.rt.handle({ kind: "snapshot" }));
  if (all.kind !== "snapshot") throw new Error(all.kind);
  for (const [id, m] of Object.entries(all.snapshot.meshes)) meshes.set(id, m);
  const triangles = [...meshes.values()].reduce((n, m) => n + m.indices.length / 3, 0);
  const input = { bodies: all.snapshot.bodies, meshes, hidden: new Set<string>(), planeSize: 0, accept: new Set(["edge", "face", "body"] as const), planesXray: false };
  const spots = times(200, () => 0).map((_, i) => project([((i * 37) % 120) - 60, ((i * 53) % 120) - 60, (i * 7) % 30]));
  for (const s of spots.slice(0, 40)) pickAt(s.x, s.y, input);
  note(`pointer: what is under it, 25 pegs (${triangles} triangles)`, spots.map((s) => {
    const t0 = performance.now();
    pickAt(s.x, s.y, input);
    return performance.now() - t0;
  }));

  const { d: g } = grid(8);
  for (let i = 0; i < 24; i++) g.edit("sketch.circle.center", { center: [20 + (i % 8) * 30, 20 + Math.floor(i / 8) * 30], radius: 6 });
  const sk = g.shown.sketches[0]!;
  const flat = (p: readonly [number, number]) => ({ x: p[0] * 4, y: p[1] * 4 });
  const at = times(200, () => 0).map((_, i): [number, number] => [(i * 37.3) % 240, (i * 53.7) % 240]);
  const snap = (p: [number, number]) => snapPoint({ cursor: p, px: 0.25, points: sk.points, curves: snapCurves(sk), prev: [5, 5], minor: 10, snapOn: true, suppress: false, midpointsOnly: false, lineTool: true });
  for (const p of at.slice(0, 40)) snap(p), pickSketch(sk, flat, p[0] * 4, p[1] * 4);
  note(`pointer: snap a point, ${sk.curves.length} curves`, at.map((p) => {
    const t0 = performance.now();
    snap(p);
    return performance.now() - t0;
  }));
  note(`pointer: the sketch curve under it, ${sk.curves.length} curves`, at.map((p) => {
    const t0 = performance.now();
    pickSketch(sk, flat, p[0] * 4, p[1] * 4);
    return performance.now() - t0;
  }));
}

if (process.argv.includes("--json")) process.stdout.write(`${JSON.stringify(rows)}\n`);
else for (const [name, r] of Object.entries(rows)) process.stdout.write(`${r.median.toFixed(r.median < 10 ? 3 : 1).padStart(9)} ms  ${name}${r.n > 1 ? `  (max ${r.max.toFixed(r.max < 10 ? 2 : 0)})` : ""}\n`);
