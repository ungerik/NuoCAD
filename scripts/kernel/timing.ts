// How long today's kernel adapter and any other take for the steps of the timing table of 2026-11-21
// (docs/plans/2026-11-21-remote-runtime-findings.md): a 40 × 30 mm rectangle with a hole extruded, every edge filleted at
// 2 mm, the body tessellated at 0.01 mm, the extrude's distance changed (which builds the fillet again); and loading, and
// one empty call into the module (docs/kernel-gate-km0-measuring.md, "The timing script").
//
//   node --import tsx scripts/kernel/timing.ts [--second <file>]... [--runs <n>] [--json <file>]
//
// Each --second names an adapter (tests/kernel-gate/adapter.ts). Every adapter has a process of its own, so that none finds
// the operations' JavaScript warmed by another, and only one process works at a time: the first run of each is cold, then
// the adapters take turns for the warm ones (ten). Compare only numbers of one run, on a machine that does nothing else.

import { fork, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Body, GeometryKernel } from "../../src/kernel/types.js";

/** Milliseconds a step took: altogether, and inside the adapter's methods. */
interface Time { readonly total: number; readonly kernel: number }
const STEPS = ["extrude", "fillet every edge", "tessellate at 0.01 mm", "amend the extrude"] as const;
type Loaded = { readonly name: string; readonly importing: number; readonly loading: number };
type Ran = { readonly steps: readonly Time[]; readonly emptyCall: number | null; readonly made: Made };
/** What the run built, to see that the adapters did the same work. */
interface Made { readonly volume: number; readonly amended: number; readonly vertices: number; readonly triangles: number }

const TODAY = "today";
const EMPTY_CALLS = 100_000;

if (process.send) await child(process.argv[2]!);
else await main();

// ---- One adapter, in a process of its own ----

async function child(file: string): Promise<void> {
  const reply = (m: Loaded | Ran | { readonly error: string }) => process.send!(m);
  try {
    const { loaded, run } = await open(file);
    process.on("message", (first: boolean) => {
      try {
        reply(run(first));
      } catch (e) {
        reply({ error: String((e as Error).stack ?? e) });
      }
    });
    reply(loaded);
  } catch (e) {
    reply({ error: String((e as Error).stack ?? e) });
  }
}

async function open(file: string): Promise<{ loaded: Loaded; run: (first: boolean) => Ran }> {
  const { PilotCadOps } = await import("../../src/ops/cadops.js");
  const { initPlanegcsSolver } = await import("../../src/sketch/planegcs.js");
  const solver = await initPlanegcsSolver();
  let name = "today's adapter", kernel: GeometryKernel, emptyCall: (() => void) | undefined, importing: number, loading: number;
  if (file === TODAY) {
    const t0 = performance.now();
    const { initReplicadKernel } = await import("../../src/kernel/replicad.js");
    const t1 = performance.now();
    kernel = await initReplicadKernel();
    loading = performance.now() - t1;
    importing = t1 - t0;
    emptyCall = (await import("../../tests/kernel-gate/today.js")).emptyCall();
  } else {
    const { alone, Watch } = await import("../../tests/kernel-gate/pair.js");
    const { adapterFile } = await import("../../tests/kernel-gate/adapter.js");
    const t0 = performance.now();
    const openAdapter = await adapterFile(file);
    const t1 = performance.now();
    const second = await openAdapter();
    loading = performance.now() - t1;
    importing = t1 - t0;
    kernel = alone(second, new Watch());
    ({ name, emptyCall } = second);
  }

  let inside = 0, depth = 0;
  const timed = new Proxy(kernel, {
    get(k, m) {
      const f = Reflect.get(k, m) as unknown;
      if (typeof f !== "function") return f;
      return (...args: unknown[]) => {
        const t0 = performance.now();
        depth++;
        try {
          return f.apply(k, args);
        } finally {
          if (!--depth) inside += performance.now() - t0;
        }
      };
    },
  });
  const time = <T>(f: () => T): { value: T; time: Time } => {
    inside = 0;
    const t0 = performance.now();
    const value = f();
    return { value, time: { total: performance.now() - t0, kernel: inside } };
  };

  const run = (first: boolean): Ran => {
    // What the runs before left is collected here and not in the middle of a step.
    (globalThis as { gc?: () => void }).gc?.();
    // A document of its own, so that nothing a run before built is found again.
    const ops = new PilotCadOps(timed, solver);
    let n = 0;
    const meta = () => ({ intent: "timing", expected_revision: ops.getState().revision, operationId: `op-${++n}` });
    const must = <T>(r: { ok: true; value: T } | { ok: false; error: { what: string } }): T => {
      if (!r.ok) throw new Error(r.error.what);
      return r.value;
    };
    const command = (id: string, params: Record<string, unknown>) => {
      const r = must(ops.execute(id, params, meta()));
      if (r.evaluation.status === "failed") throw new Error(`${id}: ${r.evaluation.error?.what}`);
      return r;
    };
    const body = (): Body => ops.displayBodies()[0]!.body;
    must(ops.sketch.create({ plane: "XY" }, meta()));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta()));
    must(ops.sketch.circleCenter({ center: [20, 15], radius: 5 }, meta()));
    must(ops.sketch.finish({}, meta()));

    const extrude = time(() => command("solid.extrude", { distance: 10 }));
    const step = extrude.value.feature;
    const fillet = time(() => command("solid.fillet", { edges: { all: step }, radius: 2 }));
    const filleted = body();
    const mesh = time(() => timed.tessellate(filleted, "display", 0.01));
    const amend = time(() => {
      const r = must(ops.amend(step, { distance: 12 }, meta()));
      if (r.evaluation.status === "failed") throw new Error(`amend: ${r.evaluation.error?.what}`);
    });

    let empty: number | null = null;
    if (emptyCall) {
      const calls = first ? 1 : EMPTY_CALLS;
      const t0 = performance.now();
      for (let i = 0; i < calls; i++) emptyCall();
      empty = (performance.now() - t0) / calls;
    }
    return {
      steps: [extrude.time, fillet.time, mesh.time, amend.time],
      emptyCall: empty,
      made: { volume: kernel.measure(filleted).volume_mm3!, amended: kernel.measure(body()).volume_mm3!, vertices: mesh.value.positions.length / 3, triangles: mesh.value.indices.length / 3 },
    };
  };
  return { loaded: { name, importing, loading }, run };
}

// ---- All of them, in turns ----

interface Row { readonly what: string; readonly unit: "ms" | "µs"; readonly cold: number; readonly warm: readonly number[] }

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const files = [TODAY];
  let runs = 10, json: string | undefined;
  while (args.length) {
    const a = args.shift(), v = args.shift();
    if (a === "--second" && v) files.push(v);
    else if (a === "--runs" && Number(v) > 0) runs = Number(v);
    else if (a === "--json" && v) json = v;
    else throw new Error("usage: node --import tsx scripts/kernel/timing.ts [--second <file>]... [--runs <n>] [--json <file>]");
  }

  const load = os.loadavg()[0]!;
  const machine = { cpu: os.cpus()[0]!.model, cores: os.cpus().length, system: `${os.type()} ${os.release()}`, load };
  const kept: Awaited<ReturnType<typeof start>>[] = [];
  for (const f of files) kept.push(await start(f)); // the first process of each: loading, cold
  const ran: Ran[][] = files.map(() => []);
  for (let i = 0; i <= runs; i++) for (const [a, k] of kept.entries()) ran[a]!.push(await k.ask<Ran>(i === 0));
  for (const k of kept) k.stop();
  // An adapter loads once in a process, so a warm load is one in a new process, its files in the system's cache.
  const loads: Loaded[][] = kept.map((k) => [k.loaded]);
  for (let i = 0; i < runs; i++) {
    for (const [a, f] of files.entries()) {
      const p = await start(f);
      loads[a]!.push(p.loaded);
      p.stop();
    }
  }

  const adapters = files.map((file, a) => {
    const rows: Row[] = [];
    const row = (what: string, unit: Row["unit"], all: readonly number[]) => rows.push({ what, unit, cold: all[0]!, warm: all.slice(1) });
    row("import the adapter's code", "ms", loads[a]!.map((l) => l.importing));
    row("load the module", "ms", loads[a]!.map((l) => l.loading));
    for (const [s, step] of STEPS.entries()) {
      row(step, "ms", ran[a]!.map((r) => r.steps[s]!.total));
      row(`  of it in the adapter`, "ms", ran[a]!.map((r) => r.steps[s]!.kernel));
    }
    if (ran[a]!.every((r) => r.emptyCall !== null)) row("an empty call", "µs", ran[a]!.map((r) => r.emptyCall! * 1000));
    return { file, name: kept[a]!.loaded.name, made: ran[a]!.at(-1)!.made, rows };
  });

  const after = os.loadavg()[0]!;
  console.log(`${machine.cpu}, ${machine.cores} cores, ${machine.system}, Node ${process.versions.node}; load average ${load.toFixed(1)} before, ${after.toFixed(1)} after`);
  // The script's own process keeps the load at 1 to 2, a little more while a module is compiled.
  if (load > 2 || after > 4) console.log("SOMETHING ELSE IS RUNNING (a load average above 2 before the first run, or above 4 after the last): these numbers are unfit for a decision");
  console.log(`cold: the first run; warm: the median of ${runs}, and the fastest and slowest\n`);
  const today = adapters[0]!;
  for (const a of adapters) {
    console.log(`${a.name}${a.file === TODAY ? "" : ` (${a.file})`}: ${a.made.vertices} vertices, ${a.made.triangles} triangles, ${a.made.volume.toFixed(3)} mm³, amended ${a.made.amended.toFixed(3)} mm³`);
    console.log(`${"".padEnd(28)}${"cold".padStart(10)}${"warm".padStart(10)}${"fastest".padStart(10)}${"slowest".padStart(10)}      ${a === today ? "" : "beside today's, warm"}`);
    for (const r of a.rows) {
      const beside = today.rows.find((t, i) => t.what === r.what && i === a.rows.indexOf(r));
      const share = beside && a !== today ? (median(r.warm) / median(beside.warm) - 1) * 100 : null;
      console.log(`${r.what.padEnd(28)}${[r.cold, median(r.warm), Math.min(...r.warm), Math.max(...r.warm)].map((x) => x.toFixed(r.unit === "µs" ? 3 : 1).padStart(10)).join("")}  ${r.unit}  ${share === null ? "" : `${share >= 0 ? "+" : ""}${share.toFixed(1)}%`}`);
    }
    console.log();
  }
  if (json) fs.writeFileSync(json, `${JSON.stringify({ machine: { ...machine, loadAfter: after }, node: process.versions.node, runs, adapters }, null, 1)}\n`);
  for (const a of adapters.slice(1)) {
    const off = (["volume", "amended"] as const).some((k) => Math.abs(a.made[k] - today.made[k]) > 1e-6 * today.made[k]);
    if (off) {
      console.log(`${a.name} built other bodies than today's adapter: its times compare nothing`);
      process.exitCode = 1;
    }
    // Fewer triangles are less work, and a coarser mesh than was asked for.
    const other = Math.abs(a.made.triangles - today.made.triangles);
    if (other) console.log(`${a.name} made ${a.made.triangles} triangles, today's adapter ${today.made.triangles}: ${other > 0.01 * today.made.triangles ? "the times of the tessellation compare nothing" : "the times of the tessellation compare with that in mind"}`);
    if (other > 0.01 * today.made.triangles) process.exitCode = 1;
  }
}

function median(all: readonly number[]): number {
  const s = [...all].sort((a, b) => a - b), half = s.length >> 1;
  return s.length % 2 ? s[half]! : (s[half - 1]! + s[half]!) / 2;
}

async function start(file: string): Promise<{ loaded: Loaded; ask: <T>(m: boolean) => Promise<T>; stop: () => void }> {
  const p: ChildProcess = fork(fileURLToPath(import.meta.url), [file], { execPath: process.versions.bun ? "node" : process.execPath, execArgv: ["--import", "tsx", "--expose-gc"], cwd: path.resolve(import.meta.dirname, "..", "..") });
  const answer = <T>() => new Promise<T>((done, failed) => {
    const gone = (code: number | null) => failed(new Error(`${file}: its process ended with ${code}`));
    p.once("exit", gone);
    p.once("message", (m: T | { error: string }) => {
      p.off("exit", gone);
      if (m && typeof m === "object" && "error" in m) {
        p.disconnect();
        failed(new Error(`${file}: ${m.error}`));
      } else done(m as T);
    });
  });
  const loaded = await answer<Loaded>();
  return { loaded, ask: <T>(m: boolean) => { const a = answer<T>(); p.send(m); return a; }, stop: () => p.disconnect() };
}
