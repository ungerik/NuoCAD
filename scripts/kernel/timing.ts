// How long the kernel module that ships and any other build of it take for the steps of the timing table of 2026-11-21
// (docs/plans/2026-11-21-remote-runtime-findings.md): a 40 × 30 mm rectangle with a hole extruded, every edge filleted at
// 2 mm, the body tessellated at 0.01 mm, the extrude's distance changed (which builds the fillet again); and loading, and
// one empty call into the module (docs/kernel-gate-km0-measuring.md, "The timing script").
//
// Each --second names an adapter (tests/kernel-gate/adapter.ts). Every adapter has a process of its own, so that none finds
// the operations' JavaScript warmed by another, and only one process works at a time: the first run of each is cold, then
// the adapters take turns for the warm ones (ten). Compare only numbers of one run, on a machine that does nothing else.

import { fork, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Kernel } from "../../src/kernel/kernel.js";
import type { Body } from "../../src/kernel/types.js";
import { readFlags } from "./args.js";

const USAGE = `usage: node --import tsx scripts/kernel/timing.ts [--second <file>]... [--runs <n>] [--json <file>]
  --second <file>  an adapter to time beside the module that ships (tests/kernel-gate/adapter.ts)
  --runs <n>       warm runs of each adapter, 10 without it
  --json <file>    writes the times as data
  exit 1 when an adapter fails or built something else than the first, which leaves its times nothing to say`;

/** Milliseconds a step took: altogether, and inside the adapter's methods. */
interface Time { readonly total: number; readonly kernel: number }
const STEPS = ["extrude", "fillet every edge", "tessellate at 0.01 mm", "amend the extrude"] as const;
type Loaded = { readonly name: string; readonly importing: number; readonly loading: number };
type Ran = { readonly steps: readonly Time[]; readonly emptyCall: number | null; readonly made: Made };
/** What a run built, to see that every run of every adapter did the same work. */
interface Made {
  readonly volume: number;
  readonly amended: number;
  readonly vertices: number;
  readonly triangles: number;
  /** Points of the mesh with a normal, and pieces of line along the edges: a mesh without them is less work. */
  readonly normals: number;
  readonly lines: number;
}

const SHIPS = "ships";
const EMPTY_CALLS = 100_000;
/** The environment variable that makes this script the process of the adapter it names. */
const CHILD = "KERNEL_TIMING_ADAPTER";

// Told by a variable and not by the channel: whatever starts this script may give it a channel of its own.
if (process.env[CHILD]) await child(process.env[CHILD]);
else await main();

// ---- One adapter, in a process of its own ----

async function child(file: string): Promise<void> {
  const reply = (m: Loaded | Ran | { readonly error: string }) => process.send!(m);
  // Whatever an adapter leaves running, such as a timer, must not keep the process from ending when it is told to, nor
  // when the adapter failed to open.
  process.on("disconnect", () => process.exit());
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
  const { DesignOps } = await import("../../src/ops/cadops.js");
  const { initSketchSolver } = await import("../../src/sketch/load-solver.js");
  const solver = await initSketchSolver();
  // What an adapter's missing methods were asked for: the app takes some refusals for an answer and goes on.
  let missed: () => string | null = () => null;
  let name = "the kernel module that ships", kernel: Kernel, emptyCall: (() => void) | undefined, importing: number, loading: number;
  if (file === SHIPS) {
    const t0 = performance.now();
    const { initKernel } = await import("../../src/kernel/load-module.js");
    const t1 = performance.now();
    const ships = await initKernel();
    loading = performance.now() - t1;
    importing = t1 - t0;
    kernel = ships;
    emptyCall = () => ships.instance.emptyCall();
  } else {
    const { alone, Watch } = await import("../../tests/kernel-gate/pair.js");
    const { adapterFile } = await import("../../tests/kernel-gate/adapter.js");
    const t0 = performance.now();
    const openAdapter = await adapterFile(file);
    const t1 = performance.now();
    const second = await openAdapter();
    loading = performance.now() - t1;
    importing = t1 - t0;
    const watch = new Watch();
    kernel = alone(second, watch);
    missed = () => watch.take();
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
    const ops = new DesignOps(timed, solver);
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
    const mesh = time(() => timed.take({ op: "tessellate", body: filleted, purpose: "display", tolerance: 0.01 }));
    const amend = time(() => {
      const r = must(ops.amend(step, { distance: 12 }, meta()));
      if (r.evaluation.status === "failed") throw new Error(`amend: ${r.evaluation.error?.what}`);
    });

    const { volume_mm3: volume } = kernel.take({ op: "measure", body: filleted }), { volume_mm3: amended } = kernel.take({ op: "measure", body: body() }), m = mesh.value;
    const without = missed();
    if (without) throw new Error(without);
    if (volume === null || amended === null) throw new Error("the body has no volume");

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
      made: { volume, amended, vertices: m.positions.length / 3, triangles: m.indices.length / 3, normals: m.normals.length / 3, lines: m.lines.length / 6 },
    };
  };
  return { loaded: { name, importing, loading }, run };
}

// ---- All of them, in turns ----

interface Row { readonly what: string; readonly unit: "ms" | "µs"; readonly cold: number; readonly warm: readonly number[] }

async function main(): Promise<void> {
  const { given } = readFlags(USAGE, { "--second": true, "--runs": true, "--json": true }, false);
  const files = [SHIPS, ...(given.get("--second") ?? [])], runs = Number(given.get("--runs")?.at(-1) ?? 10), json = given.get("--json")?.at(-1);
  if (!Number.isInteger(runs) || runs < 1) {
    console.error(`--runs takes a whole number from 1\n${USAGE}`);
    process.exit(2);
  }

  const load = os.loadavg()[0]!;
  const machine = { cpu: os.cpus()[0]!.model, cores: os.cpus().length, system: `${os.type()} ${os.release()}`, load };
  const kept: Awaited<ReturnType<typeof start>>[] = [];
  for (const f of files) kept.push(await start(f)); // the first process of each: loading, cold
  const ran: Ran[][] = files.map(() => []);
  for (let i = 0; i <= runs; i++) for (const [a, k] of kept.entries()) ran[a]!.push(await k.ask<Ran>(i === 0));
  for (const k of kept) await k.stop();
  // An adapter loads once in a process, so a warm load is one in a new process, its files in the system's cache.
  const loads: Loaded[][] = kept.map((k) => [k.loaded]);
  for (let i = 0; i < runs; i++) {
    for (const [a, f] of files.entries()) {
      const p = await start(f);
      loads[a]!.push(p.loaded);
      await p.stop();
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
    return { file, name: kept[a]!.loaded.name, made: ran[a]!.map((r) => r.made), rows };
  });

  const after = os.loadavg()[0]!;
  console.log(`${machine.cpu}, ${machine.cores} cores, ${machine.system}, Node ${process.versions.node}; load average ${load.toFixed(1)} before, ${after.toFixed(1)} after`);
  // The script's own process keeps the load at 1 to 2, a little more while a module is compiled.
  if (load > 2 || after > 4) console.log("SOMETHING ELSE IS RUNNING (a load average above 2 before the first run, or above 4 after the last): these numbers are unfit for a decision");
  console.log(`cold: the first run; warm: the median of ${runs}, and the fastest and slowest\n`);
  const ships = adapters[0]!, right = ships.made[0]!;
  for (const a of adapters) {
    console.log(`${a.name}${a.file === SHIPS ? "" : ` (${a.file})`}: ${a.made[0]!.vertices} vertices, ${a.made[0]!.triangles} triangles, ${a.made[0]!.volume.toFixed(3)} mm³, amended ${a.made[0]!.amended.toFixed(3)} mm³`);
    console.log(`${"".padEnd(28)}${"cold".padStart(10)}${"warm".padStart(10)}${"fastest".padStart(10)}${"slowest".padStart(10)}      ${a === ships ? "" : "beside the first, warm"}`);
    for (const r of a.rows) {
      const beside = ships.rows.find((t, i) => t.what === r.what && i === a.rows.indexOf(r));
      const share = beside && a !== ships ? (median(r.warm) / median(beside.warm) - 1) * 100 : null;
      console.log(`${r.what.padEnd(28)}${[r.cold, median(r.warm), Math.min(...r.warm), Math.max(...r.warm)].map((x) => x.toFixed(r.unit === "µs" ? 3 : 1).padStart(10)).join("")}  ${r.unit}  ${share === null ? "" : `${share >= 0 ? "+" : ""}${share.toFixed(1)}%`}`);
    }
    console.log();
  }
  if (json) fs.writeFileSync(json, `${JSON.stringify({ machine: { ...machine, loadAfter: after }, node: process.versions.node, runs, adapters }, null, 1)}\n`);
  // Every run, not only the last: one that built something else took another time.
  for (const a of adapters) {
    const wrong = a.made.flatMap((m, i) => otherWork(m, right).map((what) => `run ${i + 1}: ${what}`));
    if (wrong.length) {
      console.log(`${a.name} did other work than the module that ships in its first run, so its times compare nothing:\n  ${wrong.slice(0, 5).join("\n  ")}`);
      process.exitCode = 1;
    } else if (a.made.some((m) => m.triangles !== right.triangles)) console.log(`${a.name} made another number of triangles than the module that ships, by less than 1%: compare the times of the tessellation with that in mind`);
  }
}

/** In what a run's result is not the first's: other bodies, or a mesh of more or less work. */
function otherWork(m: Made, right: Made): string[] {
  const off = (k: keyof Made, share: number) => (Math.abs(m[k] - right[k]) <= share * right[k] ? [] : [`${k} ${m[k]}, the first's ${right[k]}`]);
  return [...off("volume", 1e-6), ...off("amended", 1e-6), ...off("vertices", 0.01), ...off("triangles", 0.01), ...off("lines", 0.01), ...(m.normals === m.vertices ? [] : [`${m.normals} normals for ${m.vertices} vertices`])];
}

function median(all: readonly number[]): number {
  const s = [...all].sort((a, b) => a - b), half = s.length >> 1;
  return s.length % 2 ? s[half]! : (s[half - 1]! + s[half]!) / 2;
}

async function start(file: string): Promise<{ loaded: Loaded; ask: <T>(m: boolean) => Promise<T>; stop: () => Promise<void> }> {
  const p: ChildProcess = fork(fileURLToPath(import.meta.url), [], { execPath: process.versions.bun ? "node" : process.execPath, execArgv: ["--import", "tsx", "--expose-gc"], cwd: path.resolve(import.meta.dirname, "..", ".."), env: { ...process.env, [CHILD]: file } });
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
  return {
    loaded,
    ask: <T>(m: boolean) => { const a = answer<T>(); p.send(m); return a; },
    // Waited for, so that the next process does not work beside one that is ending.
    stop: () => new Promise((done) => { p.once("exit", () => done()); p.disconnect(); }),
  };
}
