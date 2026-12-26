// DXF fuzzing, after the SVG fuzzer (tests/svg-fuzz.test.ts): mutations of a seed corpus of DXFs through the reader
// (src/sketch/dxfRead.ts), the Insert DXF dialog's filter (src/sketch/dxfFilter.ts) and, as an agent sends them,
// sketch.insert_dxf and sketch.drawing_bounds. The corpus is the DXFs the other DXF tests read and a few written here
// for the entities they leave out (knotted and weighted splines, elliptical arcs, a polyline mesh, block arrays, MTEXT,
// a binary DXF in base64); the mutations break the pairing, swap and repeat groups, put hostile numbers and codes in,
// truncate, nest and fan out blocks, and flip bytes of the binary one.
//
// Every case must hold: nothing throws past a typed refusal (DrawingError in the pure functions; a typed error code,
// never Internal, through the ops); a refusal commits nothing; the same input gives the same output; a landed insert
// replays to the same sketch from its log; the lines and circles it adds lie in the box sketch.drawing_bounds gives,
// placed as the insert places it; fit's auto_simplify is a distance the insert takes; the filter's text, with what it
// leaves out by default cut, is still read or refused (never thrown on); and each case stays within a time budget,
// scaled to how long a read the work bound stops takes on the machine running it (boundReadMs).
//
// Running it:
//   bun run test tests/dxf-fuzz.test.ts                    the default run: 150 cases, a fixed seed
//   DXF_FUZZ_ITERATIONS=5000 DXF_FUZZ_SEED=7 bun run test tests/dxf-fuzz.test.ts
//   DXF_FUZZ_FROM=<case>                                   start at a case (with DXF_FUZZ_ITERATIONS=1: that case alone)
// A failure prints the seed, the case, the command that runs it again and a minimised input.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import type { ErrorCode, Result } from "../src/ops/errors.js";
import { classifyDxf, filteredDxf } from "../src/sketch/dxfFilter.js";
import { BINARY_DXF_BASE64, dxfTextOf, readDxfDrawing } from "../src/sketch/dxfRead.js";
import { DEFAULT_TOLERANCE_MM } from "../src/sketch/drawing.js";
import { DrawingError } from "../src/sketch/svg.js";
import { DEFAULT_FILTER } from "../src/sketch/svgFilter.js";
import type { Vec2 } from "../src/kernel/types.js";
import { agentCall } from "./agent-call.js";
import { dxf, PLAN_DXF } from "./dxf-fixtures.js";
import { kernel, meta, must, solver } from "./support.js";
import { caseSeed, Rng } from "./svg-fuzz/generators.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));

const env = (k: string, d: number) => {
  const v = process.env[k];
  return v === undefined || v === "" ? d : Number(v);
};
const SEED = env("DXF_FUZZ_SEED", 20261213) >>> 0;
const ITERATIONS = env("DXF_FUZZ_ITERATIONS", 150);
const FROM = env("DXF_FUZZ_FROM", 0);
const TIMEOUT = Math.max(120_000, ITERATIONS * 4_000);
const MAX_REPORTED = 5;

const TYPED: readonly ErrorCode[] = ["UnknownCommand", "Disabled", "BadParams", "Conflict", "UnresolvedReference", "KernelFailed", "EvaluationFailed"];

/** One input: the DXF text (or a binary DXF's base64), the insert's other params, and the sketch it goes into (0 an
 *  empty open sketch, 1 one holding a rectangle, 2 none open). */
interface Case {
  readonly label: string;
  readonly text: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly prefill: 0 | 1 | 2;
}

interface Problem {
  readonly kind: string;
  readonly detail: string;
}

// ---------------------------------------------------------------------------------------------------------------------
// The corpus.

const ents = (...body: (string | number)[]) => dxf(0, "SECTION", 2, "ENTITIES", ...body, 0, "ENDSEC", 0, "EOF");

/** A binary DXF (R12 one-byte codes) of a square and a circle, in base64 as sketch.insert_dxf takes it. */
function binarySeed(): string {
  const enc = new TextEncoder();
  const b: number[] = [...enc.encode("AutoCAD Binary DXF\r\n\x1a\0")];
  const s = (c: number, v: string) => b.push(c, ...enc.encode(v), 0);
  const d = (c: number, v: number) => b.push(c, ...new Uint8Array(new Float64Array([v]).buffer));
  const i16 = (c: number, v: number) => b.push(c, ...new Uint8Array(new Int16Array([v]).buffer));
  s(0, "SECTION"); s(2, "HEADER"); s(9, "$INSUNITS"); i16(70, 1); s(0, "ENDSEC");
  s(0, "SECTION"); s(2, "ENTITIES");
  s(0, "LWPOLYLINE"); s(8, "0"); b.push(90, 4, 0, 0, 0); i16(70, 1);
  for (const [x, y] of [[0, 0], [1, 0], [1, 1], [0, 1]]) d(10, x!), d(20, y!);
  s(0, "CIRCLE"); s(8, "0"); d(10, 0.5); d(20, 0.5); d(40, 0.25);
  s(0, "ENDSEC"); s(0, "EOF");
  return Buffer.from(Uint8Array.from(b)).toString("base64");
}

function corpus(): string[] {
  const session = JSON.parse(fs.readFileSync(path.join(HERE, "sessions", "dxf-insert.calls.json"), "utf8")) as { calls: { call: { params?: { text?: unknown } } }[] };
  const fromSession = session.calls.map((c) => c.call.params?.text).filter((t): t is string => typeof t === "string" && !t.startsWith("AC1")); // not its DWG
  return [
    PLAN_DXF,
    ...new Set(fromSession),
    ents(0, "LINE", 8, "0", 10, 0, 20, 0, 11, 30, 21, 0, 0, "ARC", 8, "0", 10, 30, 20, 10, 40, 10, 50, 270, 51, 90, 0, "LINE", 8, "0", 10, 30, 20, 20, 11, 0, 21, 20, 0, "ARC", 8, "0", 10, 0, 20, 10, 40, 10, 50, 90, 51, 270),
    // A cubic spline with a triple inner knot, and a rational quadratic (a quarter circle).
    ents(0, "SPLINE", 8, "0", 70, 8, 71, 3, 72, 10, 73, 6, 40, 0, 40, 0, 40, 0, 40, 0, 40, 1, 40, 1, 40, 1, 40, 2, 40, 2, 40, 2, 10, 0, 20, 0, 10, 5, 20, 5, 10, 10, 20, 5, 10, 15, 20, 0, 10, 20, 20, 5, 10, 25, 20, 0,
      0, "SPLINE", 8, "0", 70, 12, 71, 2, 72, 6, 73, 3, 40, 0, 40, 0, 40, 0, 40, 1, 40, 1, 40, 1, 10, 10, 20, 0, 41, 1, 10, 10, 20, 10, 41, 0.7071067811865476, 10, 0, 20, 10, 41, 1),
    // An elliptical arc, a reversed circle and arc, an MTEXT and a POINT.
    ents(0, "ELLIPSE", 8, "0", 10, 0, 20, 0, 11, 20, 21, 0, 40, 0.5, 41, 0.5, 42, 4, 0, "CIRCLE", 8, "0", 10, 5, 20, 5, 40, 2, 210, 0, 220, 0, 230, -1,
      0, "ARC", 8, "0", 10, 0, 20, 0, 40, 3, 50, 0, 51, 90, 210, 0, 220, 0, 230, -1, 0, "MTEXT", 8, "0", 10, 0, 20, 0, 40, 2, 1, "A\\Pline", 0, "POINT", 8, "0", 10, 1, 20, 1),
    // A polyline mesh (it draws nothing NuoCAD reads), a 3D polyline with bulges, and a block array with nested blocks.
    dxf(0, "SECTION", 2, "BLOCKS",
      0, "BLOCK", 2, "IN", 70, 0, 10, 0, 20, 0, 0, "CIRCLE", 8, "0", 10, 0, 20, 0, 40, 1, 0, "ENDBLK",
      0, "BLOCK", 2, "OUT", 70, 0, 10, 0, 20, 0, 0, "INSERT", 8, "0", 2, "IN", 10, 2, 20, 0, 41, 2, 42, 2, 50, 30, 0, "LINE", 8, "0", 10, 0, 20, 0, 11, 4, 21, 0, 0, "ENDBLK", 0, "ENDSEC",
      0, "SECTION", 2, "ENTITIES",
      0, "POLYLINE", 8, "0", 66, 1, 70, 16, 71, 2, 72, 2, 0, "VERTEX", 8, "0", 10, 0, 20, 0, 70, 64, 0, "VERTEX", 8, "0", 10, 1, 20, 0, 70, 64, 0, "SEQEND",
      0, "POLYLINE", 8, "0", 66, 1, 70, 1, 0, "VERTEX", 8, "0", 10, 0, 20, 0, 42, 0.5, 0, "VERTEX", 8, "0", 10, 10, 20, 0, 0, "VERTEX", 8, "0", 10, 10, 20, 10, 42, -1, 0, "SEQEND",
      0, "INSERT", 8, "0", 2, "OUT", 10, 20, 20, 0, 70, 3, 71, 2, 44, 8, 45, 6,
      0, "ENDSEC", 0, "EOF"),
    binarySeed(),
  ];
}

// ---------------------------------------------------------------------------------------------------------------------
// The mutations.

const HOSTILE_VALUES = ["", " ", "nan", "NaN", "inf", "-inf", "1e308", "-1e308", "1e11", "-1e11", "1e12", "-0", "0", "1e-320", "0x10", "1,5", "x", "999999999999", "-32769", "32768", "4294967296", "\u0000", "AC1032"];
const CODES = [0, 1, 2, 3, 5, 8, 9, 10, 11, 20, 21, 30, 40, 41, 42, 43, 44, 45, 50, 51, 60, 62, 66, 67, 70, 71, 72, 73, 74, 90, 210, 220, 230, 420, 999, -5, 1001];
const RECORDS = ["LINE", "ARC", "CIRCLE", "ELLIPSE", "LWPOLYLINE", "POLYLINE", "VERTEX", "SEQEND", "SPLINE", "INSERT", "TEXT", "MTEXT", "POINT", "HATCH", "DIMENSION", "SECTION", "ENDSEC", "BLOCK", "ENDBLK", "EOF"];

/** A random entity record (its groups as lines), well formed or nearly. */
function record(r: Rng): string[] {
  const n = () => String(r.chance(0.1) ? r.pick(HOSTILE_VALUES) : r.dec(-200, 200));
  const kind = r.pick(RECORDS);
  const out = ["0", kind, "8", r.pick(["0", "A", "B"])];
  const groups = r.int(0, 12);
  for (let i = 0; i < groups; i++) {
    const code = r.pick([10, 20, 11, 21, 40, 41, 42, 50, 51, 70, 71, 72, 73, 90, 2, 62, 210, 220, 230]);
    out.push(String(code), code === 2 ? r.pick(["B", "A", "*D1", ""]) : code === 70 || code === 71 || code === 72 || code === 73 || code === 90 || code === 62 ? String(r.int(-3, 40)) : n());
  }
  return out;
}

/** A block bomb: `depth` blocks each inserting the one below it `fan` times, or a block that inserts itself. */
function blockBomb(r: Rng): string {
  if (r.chance(0.3)) return dxf(0, "SECTION", 2, "BLOCKS", 0, "BLOCK", 2, "S", 10, 0, 20, 0, 0, "INSERT", 8, "0", 2, "S", 10, 1, 20, 0, 0, "LINE", 8, "0", 10, 0, 20, 0, 11, 1, 21, 0, 0, "ENDBLK", 0, "ENDSEC", 0, "SECTION", 2, "ENTITIES", 0, "INSERT", 8, "0", 2, "S", 10, 0, 20, 0, 0, "ENDSEC", 0, "EOF");
  const depth = r.int(2, 20), fan = r.int(2, 12);
  const blocks: (string | number)[] = [0, "SECTION", 2, "BLOCKS", 0, "BLOCK", 2, "B0", 10, 0, 20, 0, ...(r.chance(0.5) ? [0, "LINE", 8, "0", 10, 0, 20, 0, 11, 1, 21, 0] : []), 0, "ENDBLK"];
  for (let k = 1; k <= depth; k++) {
    blocks.push(0, "BLOCK", 2, `B${k}`, 10, 0, 20, 0);
    for (let j = 0; j < fan; j++) blocks.push(0, "INSERT", 8, "0", 2, `B${k - 1}`, 10, j, 20, 0, ...(r.chance(0.2) ? [70, r.int(1, 50), 71, r.int(1, 50)] : []));
    blocks.push(0, "ENDBLK");
  }
  return dxf(...blocks, 0, "ENDSEC", 0, "SECTION", 2, "ENTITIES", 0, "INSERT", 8, "0", 2, `B${depth}`, 10, 0, 20, 0, 0, "ENDSEC", 0, "EOF");
}

/** `base` mutated one to four times (or a block bomb), with a label naming what was done. */
function mutate(r: Rng, base: string): { label: string; text: string } {
  if (r.chance(0.06)) return { label: "block bomb", text: blockBomb(r) };
  if (base.startsWith(BINARY_DXF_BASE64)) {
    // Flip, drop or repeat bytes of the binary file, after its sentinel.
    const bytes = [...Buffer.from(base, "base64")];
    const what: string[] = [];
    for (let k = r.int(1, 4); k > 0; k--) {
      const at = r.int(22, bytes.length - 1);
      const m = r.int(0, 2);
      if (m === 0) (bytes[at] = r.int(0, 255)), what.push("flip");
      else if (m === 1) bytes.splice(at, r.int(1, 16)), what.push("drop");
      else bytes.splice(at, 0, ...bytes.slice(at, at + r.int(1, 30))), what.push("repeat");
    }
    return { label: `binary ${what.join("+")}`, text: Buffer.from(Uint8Array.from(bytes)).toString("base64") };
  }
  let lines = base.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const what: string[] = [];
  const pairAt = () => 2 * r.int(0, Math.max(0, Math.floor(lines.length / 2) - 1));
  for (let k = r.int(1, 4); k > 0; k--) {
    const m = r.int(0, 10);
    const i = pairAt();
    switch (m) {
      case 0: lines.splice(r.int(0, lines.length - 1), 1), what.push("drop line"); break;
      case 1: lines.splice(i, 0, ...lines.slice(i, i + 2)), what.push("repeat pair"); break;
      case 2: {
        const j = pairAt();
        const a = lines.slice(i, i + 2), b = lines.slice(j, j + 2);
        if (a.length === 2 && b.length === 2) lines.splice(i, 2, ...b), lines.splice(j, 2, ...a);
        what.push("swap pairs");
        break;
      }
      case 3: if (i + 1 < lines.length) lines[i + 1] = r.pick(HOSTILE_VALUES); what.push("hostile value"); break;
      case 4: if (i + 1 < lines.length) lines[i + 1] = String(r.dec(-1e6, 1e6)); what.push("random value"); break;
      case 5: lines[i] = String(r.pick(CODES)); what.push("code"); break;
      case 6: lines.splice(i, 0, ...record(r)), what.push("record"); break;
      case 7: lines = lines.slice(0, r.int(0, lines.length)), what.push("truncate"); break;
      case 8: {
        // A record repeated many times: past the entity cap at times.
        const start = lines.findIndex((l, q) => q % 2 === 1 && ["LINE", "CIRCLE", "LWPOLYLINE", "INSERT"].includes(l.trim()));
        if (start > 0) {
          let end = start + 1;
          while (end + 1 < lines.length && lines[end + 1]!.trim() !== "0") end += 2;
          const rec = lines.slice(start - 1, end + 1);
          const times = r.chance(0.2) ? r.int(9_000, 10_200) : r.int(2, 300);
          lines = [...lines.slice(0, start - 1), ...Array.from({ length: times }, () => rec).flat(), ...lines.slice(start - 1)];
        }
        what.push("many records");
        break;
      }
      case 9: if (i + 1 < lines.length) lines[i + 1] = ` ${lines[i + 1]}  `; what.push("padding"); break;
      default: {
        // A vertex count far above the vertices given, or a spline's counts out of step with its lists.
        const at = lines.findIndex((l, q) => q % 2 === 0 && ["90", "72", "73"].includes(l.trim()));
        if (at >= 0) lines[at + 1] = String(r.pick([0, 1, 3, 1_000_000, -1, 2147483647]));
        what.push("counts");
      }
    }
  }
  const text = lines.join(r.chance(0.15) ? "\r\n" : "\n") + (r.chance(0.8) ? "\n" : "");
  return { label: what.join("+"), text };
}

function genParams(r: Rng): Record<string, unknown> {
  const p: Record<string, unknown> = {};
  if (r.chance(0.4)) p["at"] = [r.dec(-500, 500), r.dec(-500, 500)];
  if (r.chance(0.3)) p["scale"] = r.pick([0.001, 0.5, 2, 25.4, r.dec(0.01, 50)]);
  if (r.chance(0.15)) p[r.chance(0.5) ? "width" : "height"] = r.dec(1, 400);
  if (r.chance(0.3)) p["angle"] = r.dec(-360, 360);
  if (r.chance(0.3)) p["align"] = r.pick(["origin", "center"]);
  if (r.chance(0.25)) p["simplify"] = r.pick([0.01, 0.1, 1, r.dec(0, 5)]);
  if (r.chance(0.2)) p["tolerance"] = r.pick([1e-6, 0.01, 0.5, 2]);
  if (r.chance(0.15)) p["fixed"] = true;
  return p;
}

// ---------------------------------------------------------------------------------------------------------------------
// The properties.

const now = () => performance.now();
const errorText = (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}` : String(e));

/** The value, or the DrawingError's message; null (and a problem) for anything else thrown. */
function outcome(add: (kind: string, detail: string) => void, what: string, f: () => unknown): { value: unknown } | { refusal: string } | null {
  try {
    return { value: f() };
  } catch (e) {
    if (e instanceof DrawingError) return { refusal: e.message };
    add("throws", `${what}: ${errorText(e)}`);
    return null;
  }
}

/** The reader and the dialog's filter. */
function checkPure(c: Case, add: (kind: string, detail: string) => void): void {
  const ascii = outcome(add, "dxfTextOf", () => dxfTextOf(c.text));
  if (!ascii || !("value" in ascii)) return;
  const text = ascii.value as string;
  const a = outcome(add, "readDxfDrawing", () => readDxfDrawing(text).geometry);
  const b = outcome(add, "readDxfDrawing", () => readDxfDrawing(text).geometry);
  if (a && b && JSON.stringify(a) !== JSON.stringify(b)) add("nondeterministic", "readDxfDrawing gave two answers");
  let filtered: string | null = null;
  try {
    const k = classifyDxf(text);
    if (a && "value" in a && k.error !== null) add("filter", `the reader reads it but the filter says ${k.error}`);
    filtered = filteredDxf(k, DEFAULT_FILTER);
  } catch (e) {
    add("throws", `the filter: ${errorText(e)}`);
  }
  if (filtered !== null) outcome(add, "readDxfDrawing (filtered)", () => readDxfDrawing(filtered!));
}

function session(prefill: Case["prefill"]): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  if (prefill === 2) return ops;
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
  if (prefill === 1) must(ops.sketch.rectangleTwoPoint({ p0: [-5, -5], p1: [5, 5] }, meta(ops, "a rectangle")));
  return ops;
}

const stamp = (ops: PilotCadOps) => {
  const s = ops.getState();
  return `revision ${s.revision}, head ${s.head}`;
};
const shapeOf = (ops: PilotCadOps) => {
  const v = ops.sketches().at(-1);
  return v ? JSON.stringify({ points: v.points, curves: v.curves }) : "no sketch";
};
function outcomeOf(r: Result<unknown>, ops: PilotCadOps): string {
  if (!r.ok) return `${r.error.code}: ${r.error.what}`;
  const v = r.value as Record<string, unknown>;
  return JSON.stringify({ curves: v["curves"], texts: v["texts"], warnings: v["warnings"], created: v["created"], sketch: shapeOf(ops) });
}

/** Where the insert puts a point of a drawing whose box is `box` (its rules, from the params). */
function placementOf(p: Readonly<Record<string, unknown>>, box: readonly [Vec2, Vec2]): (q: Vec2) => Vec2 {
  const [lo, hi] = box;
  const natural: Vec2 = [hi[0] - lo[0], hi[1] - lo[1]];
  const want = (k: string) => (typeof p[k] === "number" ? (p[k] as number) : null);
  const fromSize = want("width") !== null ? want("width")! / natural[0] : want("height") !== null ? want("height")! / natural[1] : null;
  const given = fromSize ?? want("scale") ?? 1;
  const k = given > 1e-9 && given < 1e6 ? given : 1;
  const angle = ((want("angle") ?? 0) * Math.PI) / 180;
  const pivot: Vec2 = p["align"] === "center" ? [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2] : [0, 0];
  const off = (Array.isArray(p["at"]) ? p["at"] : [0, 0]) as unknown as Vec2;
  const s = Math.sin(angle), co = Math.cos(angle);
  return (q) => {
    const x = (q[0] - pivot[0]) * k, y = (q[1] - pivot[1]) * k;
    return [x * co - y * s + off[0], x * s + y * co + off[1]];
  };
}

/** How many inserts landed: the mutations must leave drawings, not only refusals. */
const tally = { cases: 0, landed: 0 };

/** Through the ops as an agent sends them. */
function checkOps(c: Case, add: (kind: string, detail: string) => void): void {
  const call = (ops: PilotCadOps, id: string, params: Record<string, unknown>): Result<unknown> | null => {
    try {
      return agentCall(ops, id, params, meta(ops, `fuzz ${id}`));
    } catch (e) {
      add("throws", `${id}: ${errorText(e)}`);
      return null;
    }
  };
  const refusal = (what: string, r: Result<unknown>, ops: PilotCadOps, before: string) => {
    if (r.ok) return;
    if (!TYPED.includes(r.error.code)) add("untyped", `${what}: ${r.error.code}: ${r.error.what}`);
    if (r.error.sideEffects !== "none" || stamp(ops) !== before) add("committed", `${what} refused (${r.error.code}) but committed: ${r.error.sideEffects}, ${before} → ${stamp(ops)}`);
  };
  const params = { text: c.text, ...c.params, ...(c.prefill === 2 ? { plane: "XZ" } : {}) };
  const ops = session(c.prefill);
  const before = stamp(ops);
  const r = call(ops, "sketch.insert_dxf", params);
  if (!r) return;
  refusal("sketch.insert_dxf", r, ops, before);
  tally.cases++;
  if (r.ok) tally.landed++;
  const twin = session(c.prefill);
  const r2 = call(twin, "sketch.insert_dxf", params);
  if (r2 && outcomeOf(r, ops) !== outcomeOf(r2, twin)) add("nondeterministic", `sketch.insert_dxf: ${outcomeOf(r, ops).slice(0, 300)} vs ${outcomeOf(r2, twin).slice(0, 300)}`);
  if (r.ok) {
    try {
      const again = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
      if (shapeOf(again) !== shapeOf(ops)) add("replay", "the log replayed fresh gives another sketch");
    } catch (e) {
      add("replay", `replaying the log threw ${errorText(e)}`);
    }
  }

  const atRead = stamp(ops);
  const b = call(ops, "sketch.drawing_bounds", { text: c.text, format: "dxf", fit: true });
  if (!b) return;
  refusal("sketch.drawing_bounds", b, ops, atRead);
  if (b.ok && stamp(ops) !== atRead) add("committed", "sketch.drawing_bounds (a read) moved the document");
  if (r.ok && !b.ok) add("bounds", `the insert landed but sketch.drawing_bounds refused: ${b.error.what}`);
  if (!b.ok) return;
  const box = b.value as { min: Vec2; max: Vec2; auto_simplify?: number };

  if (r.ok) {
    // The lines and circles the insert added lie inside the box drawing_bounds gives, placed as the insert places it
    // (arcs and splines are left out: a centre or a control point may lie outside the curve's box).
    const created = new Set((r.value as { created?: { curves: readonly string[] } }).created?.curves ?? []);
    const v = ops.sketches().at(-1)!;
    const pos = new Map(v.points.map((p) => [p.id, p.pos]));
    const pts: Vec2[] = [];
    for (const cv of v.curves) {
      if (!created.has(cv.id)) continue;
      if (cv.type === "line") pts.push(pos.get(cv.start)!, pos.get(cv.end)!);
      else if (cv.type === "circle") {
        const o = pos.get(cv.center)!;
        pts.push([o[0] - cv.r, o[1] - cv.r], [o[0] + cv.r, o[1] + cv.r]);
      }
    }
    const f = placementOf(c.params, [box.min, box.max]);
    const corners = [box.min, [box.max[0], box.min[1]], box.max, [box.min[0], box.max[1]]].map((q) => f(q as Vec2));
    const lo: Vec2 = [Math.min(...corners.map((q) => q[0])), Math.min(...corners.map((q) => q[1]))];
    const hi: Vec2 = [Math.max(...corners.map((q) => q[0])), Math.max(...corners.map((q) => q[1]))];
    const t = typeof c.params["tolerance"] === "number" && (c.params["tolerance"] as number) > 0 ? Math.min(10, Math.max(1e-9, c.params["tolerance"] as number)) : DEFAULT_TOLERANCE_MM;
    const k = typeof c.params["scale"] === "number" ? Math.max(1, c.params["scale"] as number) : 1;
    // A circle drawn at a turned or sized place keeps its radius exactly; its box turns with the drawing's, so the
    // check is against the turned box's corners grown by the radius only when not turned.
    const turned = typeof c.params["angle"] === "number" && (c.params["angle"] as number) % 90 !== 0;
    if (!turned) {
      const size = [lo, hi, ...pts].reduce((m, q) => Math.max(m, Math.abs(q[0]), Math.abs(q[1])), 1);
      const eps = 3 * t * k + 1e-9 * size;
      const out = pts.find((q) => q[0] < lo[0] - eps || q[1] < lo[1] - eps || q[0] > hi[0] + eps || q[1] > hi[1] + eps);
      if (out) add("bounds", `a point the insert added, ${JSON.stringify(out)}, lies outside drawing_bounds' box placed: ${JSON.stringify([lo, hi])}`);
    }
  }

  if (box.auto_simplify !== undefined) {
    const fresh = session(0);
    const at0 = stamp(fresh);
    const fr = call(fresh, "sketch.insert_dxf", { text: c.text, simplify: box.auto_simplify });
    if (fr) {
      refusal("sketch.insert_dxf at auto_simplify", fr, fresh, at0);
      if (!fr.ok && fr.error.what.includes("`simplify`")) add("fit", `auto_simplify ${box.auto_simplify} is refused: ${fr.error.what}`);
    }
  }
}

/** How long the costliest read the reader's bounds allow takes, on this machine and under its present load: a block bomb
 *  of four inserts per level that emits lines up to MAX_DRAWING_ITEMS and is refused at MAX_WORK (src/sketch/dxfRead.ts),
 *  about 0.7 s on an M-series Mac. The median of three, measured once. */
let boundRead: number | undefined;
function boundReadMs(): number {
  if (boundRead !== undefined) return boundRead;
  const blocks: (string | number)[] = [0, "SECTION", 2, "BLOCKS", 0, "BLOCK", 2, "B0", 10, 0, 20, 0, 0, "LINE", 8, "0", 10, 0, 20, 0, 11, 1, 21, 0, 0, "ENDBLK"];
  for (let k = 1; k <= 15; k++) {
    blocks.push(0, "BLOCK", 2, `B${k}`, 10, 0, 20, 0);
    for (let j = 0; j < 4; j++) blocks.push(0, "INSERT", 8, "0", 2, `B${k - 1}`, 10, j, 20, 0);
    blocks.push(0, "ENDBLK");
  }
  const text = dxf(...blocks, 0, "ENDSEC", 0, "SECTION", 2, "ENTITIES", 0, "INSERT", 8, "0", 2, "B15", 10, 0, 20, 0, 0, "ENDSEC", 0, "EOF");
  const times = [0, 1, 2].map(() => {
    const t0 = now();
    expect(() => readDxfDrawing(text)).toThrow(/too complex/);
    return now() - t0;
  });
  return (boundRead = times.sort((a, b) => a - b)[1]!);
}

function checkCase(c: Case): Problem[] {
  const problems: Problem[] = [];
  const add = (kind: string, detail: string) => problems.push({ kind, detail });
  // The budget catches work the reader's bounds do not stop. Each half reads the text up to five times (the reader
  // twice, the filter, the filtered text; insert, its twin, the replay, drawing_bounds and auto_simplify's insert), so
  // the budget is twelve of the costliest bounded reads, or 4 s if more: a fixed 4 s failed a bounded block bomb on a
  // loaded CI runner, which reads several times slower than a laptop, and six reads left that case (62 of the default
  // seed) no room for a machine that slows down after the reads are timed (23.2 s of 22.8 s allowed). Work that nothing
  // bounds takes far longer than twice.
  const budget = Math.max(4000, 12 * boundReadMs()) + c.text.length / 200;
  let t0 = now();
  checkPure(c, add);
  let took = now() - t0;
  if (took > budget) add("slow", `the reader and the filter took ${Math.round(took)} ms (budget ${Math.round(budget)} ms)`);
  t0 = now();
  checkOps(c, add);
  took = now() - t0;
  if (took > budget) add("slow", `the commands took ${Math.round(took)} ms (budget ${Math.round(budget)} ms)`);
  return problems;
}

/** The shortest text (ddmin over its lines, within a time budget) on which `fails` still holds. */
function minimise(text: string, fails: (t: string) => boolean, budgetMs = 20_000): string {
  const t0 = now();
  let cur = text.split("\n"), n = 2;
  while (cur.length >= 2 && now() - t0 < budgetMs) {
    const chunk = Math.ceil(cur.length / n);
    let cut = false;
    for (let i = 0; i < n && now() - t0 < budgetMs; i++) {
      const next = [...cur.slice(0, i * chunk), ...cur.slice((i + 1) * chunk)];
      if (next.length !== cur.length && fails(next.join("\n"))) {
        cur = next;
        n = Math.max(n - 1, 2);
        cut = true;
        break;
      }
    }
    if (!cut) {
      if (n >= cur.length) break;
      n = Math.min(cur.length, n * 2);
    }
  }
  return cur.join("\n");
}

function report(i: number, c: Case, problems: readonly Problem[]): string {
  const kinds = new Set(problems.map((p) => p.kind));
  const small = kinds.has("slow") || c.text.startsWith(BINARY_DXF_BASE64) ? c.text : minimise(c.text, (t) => checkCase({ ...c, text: t }).some((p) => kinds.has(p.kind)));
  return [
    `DXF fuzz: seed ${SEED}, case ${i} (${c.label}); run it again with DXF_FUZZ_SEED=${SEED} DXF_FUZZ_FROM=${i} DXF_FUZZ_ITERATIONS=1 bun run test tests/dxf-fuzz.test.ts`,
    ...problems.slice(0, 8).map((p) => `  ${p.kind}: ${p.detail.slice(0, 600)}`),
    `  minimised input (${small.length} of ${c.text.length} characters): ${JSON.stringify(small.slice(0, 4000))}`,
    `  params: ${JSON.stringify(c.params)}, prefill ${c.prefill}`,
  ].join("\n");
}

describe("DXF fuzzing", () => {
  // Value: protects=a DXF nobody wrote for NuoCAD (broken pairing, hostile numbers and codes, truncation, block bombs,
  // huge counts, a damaged binary file) is a typed refusal or a drawing, never a throw, a commit, a hang or a different
  // answer twice, through the reader, the dialog's filter and both commands; fails_when=any property in the header
  // breaks; why_new=the brief's Port 4 (a DXF mutation fuzzer after the SVG one); seam=PilotCadOps through agentCall;
  // no_claim=what a mutated file draws.
  it(`mutated DXFs (seed ${SEED}, ${ITERATIONS} cases)`, () => {
    const seeds = corpus();
    const failures: string[] = [];
    for (let i = FROM; i < FROM + ITERATIONS && failures.length < MAX_REPORTED; i++) {
      const r = new Rng(caseSeed(SEED, i));
      const m = mutate(r, r.pick(seeds));
      const c: Case = { label: m.label, text: m.text, params: r.chance(0.5) ? {} : genParams(r), prefill: r.chance(0.7) ? 0 : r.chance(0.5) ? 1 : 2 };
      const problems = checkCase(c);
      if (problems.length) {
        const text = report(i, c, problems);
        console.error(text);
        failures.push(text);
      }
    }
    expect(failures).toEqual([]);
    // Most mutations still leave a drawing that lands (a third at least), so the commands are fuzzed past the reader.
    if (ITERATIONS >= 100) expect(tally.landed / tally.cases, `${tally.landed} of ${tally.cases} inserts landed`).toBeGreaterThan(1 / 3);
  }, TIMEOUT);

  // Value: protects=every seed reads cleanly before it is mutated, so the mutations start from drawings; fails_when=a
  // seed no longer reads (the corpus would only test refusals); why_new=the corpus is new; seam=none; no_claim=none.
  it("reads every seed of the corpus", () => {
    for (const t of corpus()) expect(readDxfDrawing(dxfTextOf(t)).geometry.length, t.slice(0, 80)).toBeGreaterThan(0);
    expect(checkCase({ label: "plan", text: PLAN_DXF, params: {}, prefill: 0 })).toEqual([]);
  });
});
