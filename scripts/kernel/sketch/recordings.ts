// The recorded sessions and demo designs on both solvers (step KS0 of docs/plans/2026-12-27-occt-kernel-module.md). Each
// recording is replayed entry by entry twice: with PlaneGCS answering and the Rust solver beside it on the same inputs, which
// compares every solve; and with the Rust solver answering, which compares what the design comes out as.
//
//   node --import tsx scripts/kernel/sketch/recordings.ts <out dir> [--jobs <n>] [--build solidcore|plain]
//
// <out dir> is new or empty. It writes solves.<job>.jsonl (a line per solve, compare.ts) and designs.<job>.jsonl (a line per recording).

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { initReplicadKernel } from "../../../src/kernel/replicad.js";
import { parseLog } from "../../../src/log/file.js";
import { AssetStore } from "../../../src/ops/assets.js";
import { loadableCommands, loadedParamsError, type PilotCadOps } from "../../../src/ops/cadops.js";
import { compareFingerprints, fingerprint, LogPlayer, type Fingerprint } from "../../../src/ops/player.js";
import type { ReplayState } from "../../../src/ops/replay.js";
import { assetsOf, readProject } from "../../../src/project/container.js";
import type { SketchModel } from "../../../src/sketch/model.js";
import { initPlanegcsSolver } from "../../../src/sketch/planegcs.js";
import type { SketchSolver } from "../../../src/sketch/solver.js";
import { toleranceOf } from "./bar.js";
import { apart, Beside } from "./compare.js";
import { misses } from "./constraint-error.js";
import { buildOf, moduleFile, RustSolver, SketchModule, type Build } from "./rust-solver.js";

const ROOT = path.resolve(import.meta.dirname, "../../..");
export const recordings = ["tests/sessions", "demos"].flatMap((d) => fs.readdirSync(path.join(ROOT, d)).filter((f) => f.endsWith(".nuocad")).sort().map((f) => `${d}/${f}`));

export function load(file: string) {
  const r = readProject(new Uint8Array(fs.readFileSync(path.join(ROOT, file))));
  if (!r.ok) throw new Error(`${file}: ${r.error.what}`);
  const parsed = parseLog(r.project.log, loadableCommands(), loadedParamsError);
  if (!parsed.ok) throw new Error(`${file}: ${parsed.error.what}`);
  const assets = new AssetStore();
  assets.load(Object.entries(assetsOf(r.project)));
  return { entries: parsed.log.entries.map((x) => x.entry), assets };
}

/** What one recording comes out as on the Rust solver, against PlaneGCS. */
export interface Design {
  readonly file: string;
  readonly entries: number;
  readonly solves: number;
  /** The entries after which something of the design is another, with what (TOLERANCES of src/ops/player.ts), and whether it is
   *  the bodies. */
  readonly other: readonly { readonly entry: number; readonly intent: string; readonly bodies: boolean; readonly diff: readonly string[] }[];
  /** Whether the bodies at the end are others. */
  readonly endsOther: boolean;
  /** Per sketch whose positions at the end of the recording are others: how far (mm), and its degrees of freedom. */
  readonly moved: readonly { readonly sketch: string; readonly mm: number; readonly dof: number }[];
  /** The same at any entry: the farthest. */
  readonly movedEver: number;
  /** What the Rust solver misses most when every solve builds on its own earlier ones, by kind of constraint, in mm: past the
   *  tolerance only. */
  readonly missedAlone: Readonly<Record<string, number>>;
  readonly thrown?: string;
}

const sketchesOf = (ops: PilotCadOps): Map<string, { model: SketchModel; dof: number }> => new Map([...(ops as unknown as { readonly state: ReplayState }).state.sketches].map(([id, s]) => [id, { model: s.model, dof: s.report.dof }] as const));
const bodiesOnly = (f: Fingerprint): Fingerprint => ({ revision: 0, head: 0, steps: [], bodies: f.bodies, sketches: [], conflicts: [] });

async function job(out: string, k: number, of: number, build: Build): Promise<void> {
  const kernel = await initReplicadKernel(), planegcs = await initPlanegcsSolver();
  const rust = new RustSolver(SketchModule.load(moduleFile(build)));
  let where = "", solves = 0;
  const beside = new Beside(planegcs, rust, path.join(out, `solves.${k}.jsonl`), () => where, 100);
  const counted: SketchSolver = { solve: (m, o) => (solves++, beside.solve(m, o)), determined: (m) => beside.determined(m), freedoms: (m, d) => beside.freedoms(m, d) };
  for (const file of recordings.filter((_, i) => i % of === k)) {
    const { entries, assets } = load(file);
    where = file;
    solves = 0;
    const a = new LogPlayer(kernel, counted, assets), b = new LogPlayer(kernel, rust, assets);
    const other: { entry: number; intent: string; bodies: boolean; diff: string[] }[] = [];
    const missedAlone: Record<string, number> = {};
    let moved: { sketch: string; mm: number; dof: number }[] = [], movedEver = 0, endsOther = false, thrown: string | undefined;
    for (let i = 1; i <= entries.length; i++) {
      const pg = a.at(entries, i);
      const was = fingerprint(pg), sketches = [...sketchesOf(pg)].map(([id, s]) => [id, structuredClone(s)] as const);
      try {
        const rs = b.at(entries, i), now = fingerprint(rs);
        const diff = compareFingerprints(was, now), bodies = compareFingerprints(bodiesOnly(was), bodiesOnly(now));
        endsOther = bodies.length > 0;
        if (diff.length) other.push({ entry: i - 1, intent: entries[i - 1]!.intent, bodies: bodies.length > 0, diff: diff.slice(0, 12) });
        const theirs = sketchesOf(rs);
        for (const { model, dof } of theirs.values()) {
          for (const { kind, error } of dof < 0 ? [] : misses(model)) if (!(error <= toleranceOf(model))) missedAlone[kind] = Math.max(missedAlone[kind] ?? 0, error);
        }
        moved = sketches.flatMap(([sketch, s]) => {
          const t = theirs.get(sketch);
          const mm = t ? apart(s.model, t.model) : Infinity;
          return !(mm <= toleranceOf(s.model)) ? [{ sketch, mm, dof: s.dof }] : [];
        });
        movedEver = Math.max(movedEver, ...moved.map((x) => x.mm));
      } catch (e) {
        thrown ??= `entry ${i - 1}: ${String(e).slice(0, 300)}`;
      }
    }
    const design: Design = { file, entries: entries.length, solves, other, endsOther, moved, movedEver, missedAlone, ...(thrown ? { thrown } : {}) };
    fs.appendFileSync(path.join(out, `designs.${k}.jsonl`), `${JSON.stringify(design)}\n`);
  }
}

if (process.argv[1] === import.meta.filename) {
  const [out, ...args] = process.argv.slice(2);
  const arg = (name: string, or: string) => (args.includes(name) ? args[args.indexOf(name) + 1]! : or);
  if (!out) throw new Error("usage: recordings.ts <out dir> [--jobs <n>] [--build solidcore|plain]");
  const jobs = Number(arg("--jobs", "8")), build = buildOf(args), k = arg("--job", "");
  fs.mkdirSync(out, { recursive: true });
  if (k) await job(out, Number(k), jobs, build);
  else {
    if (fs.readdirSync(out).length) throw new Error(`${out} is not empty: the records of two runs would be counted together`);
    const ended = await Promise.all(
      Array.from({ length: jobs }, (_, i) => new Promise<number>((done) => spawn(process.execPath, ["--import", "tsx", import.meta.filename, out, "--jobs", `${jobs}`, "--build", build, "--job", `${i}`], { stdio: "inherit" }).on("exit", (code) => done(code ?? 1)))),
    );
    process.exitCode = ended.some((c) => c !== 0) ? 1 : 0;
  }
}
