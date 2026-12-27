// Counts what compare.ts and recordings.ts wrote (step KS0 of docs/plans/2026-12-27-occt-kernel-module.md):
//
//   bun scripts/kernel/sketch/summary.ts <out dir> [--list <difference> | --check | --write]
//
// --check fails when the recordings differ in anything but what docs/kernel-gate-ks0.md accounts for: for each
// difference the recordings that show it and on how many inputs, how far constraints are missed, and the recordings that come
// out as another design, as expected.json holds them. --write writes it.

import fs from "node:fs";
import path from "node:path";
import type { Record_ } from "./compare.js";
import type { Design } from "./recordings.js";

const [dir, flag, wanted] = process.argv.slice(2);
if (!dir) throw new Error("usage: summary.ts <out dir> [--list <difference> | --check | --write]");
const lines = <T>(prefix: string): T[] => fs.readdirSync(dir).filter((f) => f.startsWith(prefix)).flatMap((f) => fs.readFileSync(path.join(dir, f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as T));

const file = path.join(import.meta.dirname, "expected.json");
let records = lines<Record_>("solves."), designs = lines<Design>("designs.");
if (flag === "--check") {
  const known = new Set((JSON.parse(fs.readFileSync(file, "utf8")) as { recordings: string[] }).recordings);
  const later = designs.filter((d) => !known.has(d.file)).map((d) => d.file);
  if (later.length) console.log(`not in the report, so not checked: ${later.join(", ")}`);
  (records = records.filter((r) => known.has(r.where))), (designs = designs.filter((d) => known.has(d.file)));
}
const short = (r: Record_) => {
  const of = (o: Record_["planegcs"]) => (o ? (o.thrown ?? `${o.report!.status} dof ${o.report!.dof}, worst ${o.worst ? `${o.worst.error.toExponential(1)} (${o.worst.kind} ${o.worst.id})` : "-"}, ${o.ms.toFixed(1)} ms`) : "");
  return `${r.where} #${r.n} ${r.call} ${r.input} [${r.points} pts, ${r.constraints} constraints] ${r.differs.join(", ")}${r.mm === undefined ? "" : ` ${r.mm.toExponential(2)} mm`} ${r.options.slice(0, 120)}\n    planegcs: ${of(r.planegcs)}\n    rust:     ${of(r.rust)}\n    ${JSON.stringify(r.ids ?? {})}`;
};
if (flag === "--check" || flag === "--write") {
  // Per difference, how many different inputs of each recording show it.
  const inputs: Record<string, Record<string, number>> = {};
  // How far a solver misses a kind of constraint at most, in mm: those past the tolerance.
  const missed: Record<string, number> = {};
  const farthest = (what: string, mm: number) => (missed[what] = Math.max(missed[what] ?? 0, Number(mm.toPrecision(2))));
  for (const r of new Map(records.map((r) => [`${r.where} ${r.input}`, r])).values()) {
    for (const d of r.differs) (inputs[d] ??= {})[r.where] = (inputs[d]![r.where] ?? 0) + 1;
    for (const who of ["planegcs", "rust"] as const) if (r.differs.includes(`${who} misses`)) farthest(`${who} ${r[who]!.worst!.kind}`, r[who]!.worst!.error);
  }
  for (const d of designs) for (const [kind, mm] of Object.entries(d.missedAlone)) farthest(`rust alone ${kind}`, mm);
  const sorted = <T>(o: Record<string, T>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
  const files = (f: (d: Design) => boolean) => designs.filter(f).map((d) => d.file).sort();
  const found = {
    inputs: sorted(Object.fromEntries(Object.entries(inputs).map(([d, of]) => [d, sorted(of)]))),
    missed: sorted(missed),
    positionsOther: files((d) => d.moved.length > 0),
    bodiesOther: files((d) => d.endsOther),
    thrown: files((d) => d.thrown !== undefined),
    recordings: files(() => true),
  };
  // A miss may be up to twice as far as written: how far rounding differs between processors. The rest has to be the same.
  const same = (was: typeof found): boolean =>
    JSON.stringify({ ...was, missed: 0 }) === JSON.stringify({ ...found, missed: 0 }) && Object.entries(missed).every(([what, mm]) => mm <= 2 * (was.missed[what] ?? 0)) && Object.keys(was.missed).every((what) => what in missed);
  const text = `${JSON.stringify(found, null, 2)}\n`;
  if (flag === "--write") fs.writeFileSync(file, text);
  else if (!same(JSON.parse(fs.readFileSync(file, "utf8")) as typeof found)) {
    console.error(`the recordings differ in other ways than expected.json says; found:\n${text}`);
    process.exitCode = 1;
  } else console.log(`${records.length} answers of ${designs.length} recordings differ only where docs/kernel-gate-ks0.md accounts for it`);
} else if (flag === "--list") {
  const seen = new Set<string>();
  for (const r of records) {
    if (!r.differs.includes(wanted ?? "") || seen.has(r.input)) continue;
    seen.add(r.input);
    console.log(short(r));
  }
} else {
  for (const call of ["solve", "determined", "freedoms"] as const) {
    const of = records.filter((r) => r.call === call);
    if (!of.length) continue;
    const distinct = new Map(of.map((r) => [r.input, r]));
    console.log(`${call}: ${of.length} calls, ${distinct.size} different inputs, ${new Set(of.map((r) => r.where)).size} places`);
    const count = (rs: Iterable<Record_>) => {
      const n = new Map<string, number>();
      for (const r of rs) for (const d of r.differs) n.set(d, (n.get(d) ?? 0) + 1);
      return n;
    };
    const all = count(of), inputs = count(distinct.values());
    for (const [d, n] of [...all].sort((a, b) => b[1] - a[1])) console.log(`  ${d}: ${n} calls, ${inputs.get(d)} inputs`);
    if (call === "solve") {
      const ms = (who: "planegcs" | "rust") => of.reduce((s, r) => s + (r[who]?.ms ?? 0), 0);
      console.log(`  time: planegcs ${ms("planegcs").toFixed(0)} ms, rust ${ms("rust").toFixed(0)} ms`);
    }
  }
  if (designs.length) {
    const n = (f: (d: Design) => boolean) => designs.filter(f).length;
    console.log(`recordings: ${designs.length}, with solves ${n((d) => d.solves > 0)}, positions other at the end ${n((d) => d.moved.length > 0)}, ever ${n((d) => d.movedEver > 0)}, bodies other at the end ${n((d) => d.endsOther)}, ever ${n((d) => d.other.some((o) => o.bodies))}, anything other ${n((d) => d.other.length > 0)}, thrown ${n((d) => d.thrown !== undefined)}`);
    for (const d of designs) if (d.other.length || d.thrown) console.log(`  ${d.file}: ${d.thrown ?? ""} ${d.other.length} entries other, first ${JSON.stringify(d.other[0] ?? null)?.slice(0, 420)}`);
  }
}
