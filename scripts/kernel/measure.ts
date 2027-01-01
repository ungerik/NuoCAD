// The measurements of the kernel gate (docs/plans/2026-12-27-occt-kernel-module.md, "KM0 in more detail") that need the
// module alone: what each failure says (3), how long after its deadline a boolean stops (7), and bodies as bytes (9).
// Prints Markdown for docs/kernel-gate-km0.md.
//
//   node --import tsx scripts/kernel/measure.ts [--failures] [--deadline] [--bytes]      all three without a name

import fs from "node:fs";
import path from "node:path";
import { loadableCommands, loadedParamsError } from "../../src/ops/cadops.js";
import { historyOf, replayLog } from "../../src/ops/player.js";
import { parseLog } from "../../src/log/file.js";
import { readProject } from "../../src/project/container.js";
import { initSketchSolver } from "../../src/sketch/load-solver.js";
import type { Kernel } from "../../src/kernel/kernel.js";
import type { Body } from "../../src/kernel/types.js";
import type { ModuleKernel } from "../../src/kernel/module.js";
import { FLAT } from "../../tests/kernel-module/exercise.js";
import { failureOf, holedPlates, MODULE_FOLDER, openModule } from "../../tests/kernel-module/module.js";
import { namedStackOf } from "./symbols.js";

const ROOT = path.resolve(import.meta.dirname, "../..");
const asked = process.argv.slice(2), wants = (name: string) => !asked.length || asked.includes(`--${name}`);
const median = (xs: readonly number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
const ms = (f: () => unknown): number => {
  const t0 = performance.now();
  f();
  return performance.now() - t0;
};
const block = (text: string) => console.log(`\n\`\`\`\n${text}\n\`\`\``);

if (wants("failures")) {
  const kernel = await openModule();
  const { body } = kernel.take({ op: "primitive", solid: { kind: "box", size: [10, 10, 10] }, frame: FLAT });
  const say = (what: string, f: object) => (console.log(`\n**${what}**`), block(JSON.stringify(f, null, 2)));
  say("A 50 mm fillet on a 10 mm box", failureOf(kernel, { op: "fillet", body: kernel.idOf(body), edges: "all", radius: 50 }));
  say("A panic in Rust", failureOf(kernel, { op: "fail", how: "panic" }));
  say("A trap in the C++", failureOf(kernel, { op: "fail", how: "trap" }));
  const { stack } = kernel.instance.crash!, wasm = stack.split("\n").slice(0, 5).join("\n");
  console.log("\nThe stack as the shipped module gives it, and as the symbols file and the source map read it:");
  block(wasm);
  block(namedStackOf(wasm, MODULE_FOLDER));
}

if (wants("deadline")) {
  const kernel = await openModule(), plates = holedPlates(kernel, 18), small = holedPlates(kernel, 2);
  const run = (request: Parameters<ModuleKernel["request"]>[0]) => {
    const r = kernel.request(request);
    if (!r.ok) throw new Error(r.failure.detail);
    return JSON.stringify({ ...(r.value as object), body: null });
  };
  // The first join compiles the code it runs and takes longer than those after it, so the deadlines go by the quickest.
  run(plates.join);
  const before = run(small.join), whole = Math.min(...Array.from({ length: 3 }, () => ms(() => run(plates.join))));
  console.log(`\nTwo plates with 324 holes each, joined: ${(whole / 1000).toFixed(1)} s without a deadline.\n\n| Deadline | Stopped after | Late by | During | The next join |\n|---|---|---|---|---|`);
  const late: number[] = [];
  // Ten deadlines over the whole length of the operation, so that each of its stages is met.
  for (let i = 0; i < 10; i++) {
    const deadlineMs = Math.round((whole * (i + 0.5)) / 10);
    const t0 = performance.now(), r = kernel.request(plates.join, { deadlineMs }), took = performance.now() - t0;
    const same = run(small.join) === before;
    if (!r.ok && r.failure.kind.type === "stopped") late.push(took - deadlineMs);
    const during = r.ok ? "not stopped" : r.failure.kind.type === "stopped" ? r.failure.kind.stage : r.failure.detail;
    console.log(`| ${deadlineMs} ms | ${took.toFixed(0)} ms | ${(took - deadlineMs).toFixed(0)} ms | ${during} | ${same ? "the same as before" : "DIFFERS"} |`);
  }
  console.log(`\n${late.length} of 10 were stopped.`);
  if (late.length) console.log(`\nLate by ${median(late).toFixed(0)} ms in the middle, ${Math.max(...late).toFixed(0)} ms at most, over ${late.length} stops.`);
}

if (wants("bytes")) {
  const kernel = await openModule(), made: Body[] = [];
  const note = <T>(x: T): T => {
    const body = (x as { body?: Body | null } | null)?.body;
    if (body) made.push(body);
    else if ((x as { __brand?: string } | null)?.__brand === "Body") made.push(x as Body);
    return x;
  };
  const watched = new Proxy(kernel, { get: (k, m) => (typeof Reflect.get(k, m) === "function" ? (...args: unknown[]) => note((Reflect.get(k, m) as (...a: unknown[]) => unknown).apply(k, args)) : Reflect.get(k, m)) }) as unknown as Kernel;
  const project = readProject(new Uint8Array(fs.readFileSync(path.join(ROOT, "tests/sessions/three-bodies-fillet.nuocad"))));
  if (!project.ok) throw new Error(project.error.what);
  const log = parseLog(project.project.log, loadableCommands(), loadedParamsError);
  if (!log.ok) throw new Error("the session's log");
  const ops = replayLog(watched, await initSketchSolver(), historyOf(log.log.entries, "everything"));
  const names = ops.getState().bodies.map((b) => b.name);
  console.log(`\nThe session three-bodies-fillet ends with ${names.length} bodies (${names.join(", ")}); its steps made ${made.length}.\n`);
  const told = (b: Body) => JSON.stringify([kernel.take({ op: "topology", body: b }), kernel.take({ op: "measure", body: b }), kernel.take({ op: "faceSurfaces", body: b })]);
  let write = 0, read = 0, size = 0, same = 0, again = 0, largest = 0;
  const taken = kernel.instance.memoryTaken, outside: Uint8Array[] = [];
  for (const body of made) {
    const first = kernel.writeBodies([body]);
    write += median(Array.from({ length: 10 }, () => ms(() => kernel.writeBodies([body]))));
    read += median(Array.from({ length: 10 }, () => ms(() => kernel.readBodies(first)[0]!)));
    size += first.length;
    largest = Math.max(largest, first.length);
    outside.push(first);
    const back = kernel.readBodies(first)[0]!;
    if (told(back) === told(body)) same++;
    if (Buffer.compare(kernel.writeBodies([back]), first) === 0) again++;
  }
  const n = made.length, kb = (x: number) => `${(x / 1000).toFixed(1)} kB`;
  console.log(`| Per body, in the middle of ten | |\n|---|---|\n| Size | ${kb(size / n)}, the largest ${kb(largest)} |\n| Writing | ${(write / n).toFixed(2)} ms |\n| Reading | ${(read / n).toFixed(2)} ms |\n| Faces, edges, corners, measures and surfaces the same, in the same order, to the last bit | ${same} of ${n} |\n| Written again, the same bytes | ${again} of ${n} |\n| More of the instance's memory taken, with ten copies of each body at a time | ${kb(kernel.instance.memoryTaken - taken)} |\n| Held outside, all bodies together | ${kb(outside.reduce((s, b) => s + b.length, 0))} |`);
  console.log(`\nThe most memory the instance needed: ${(kernel.instance.memoryTaken / 1e6).toFixed(1)} MB after everything above, ${(taken / 1e6).toFixed(1)} MB when only the session had run, and the same bodies as bytes ${kb(outside.reduce((s, b) => s + b.length, 0))}.`);
  const { a } = holedPlates(kernel, 18), plate = kernel.request({ op: "writeBodies", bodies: [a] });
  if (plate.ok) {
    const bytes = plate.value;
    console.log(`\nA plate with 324 holes: ${kb(bytes.length)}, written in ${median(Array.from({ length: 5 }, () => ms(() => kernel.request({ op: "writeBodies", bodies: [a] })))).toFixed(1)} ms, read in ${median(Array.from({ length: 5 }, () => ms(() => kernel.readBodies(bytes)))).toFixed(1)} ms.`);
  }
}
