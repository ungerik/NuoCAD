// SVG fuzzing (plan P2, docs/plans/2026-12-13-plan-scans.md): generated and mutated SVGs through the reader
// (src/sketch/svg.ts), the insert's planner (src/sketch/drawing.ts) and, as an agent sends them, sketch.insert_svg and
// sketch.drawing_bounds. Inputs come from tests/svg-fuzz/generators.ts: a grammar that writes random well-formed SVGs
// (each in two spellings), and mutations of a seed corpus (tests/svg-fuzz/corpus/ and the reader tests' inputs).
//
// Every case must hold: nothing throws past a typed refusal (DrawingError in the pure functions; a typed error code,
// never Internal, through the ops); a refusal commits nothing (revision and head unchanged); the same input gives the
// same output; a landed insert replays to the same sketch from its log; the box sketch.drawing_bounds gives, placed as
// the insert places it, holds the curves the insert added (and is their box when nothing was left out); the
// auto_simplify that `fit` gives is a distance the insert takes; the two spellings of a generated SVG read the same; and
// each case stays within a time budget, scaled to how long a read the element bound stops takes on the machine running
// it (boundReadMs). A separate case checks that reading grows linearly with the input.
//
// Running it:
//   bun run test tests/svg-fuzz.test.ts                    the default run: 150 cases of each generator, a fixed seed
//   SVG_FUZZ_ITERATIONS=5000 SVG_FUZZ_SEED=7 bun run test tests/svg-fuzz.test.ts
//                                                          a long run: that many cases of each generator, another seed
//   SVG_FUZZ_FROM=<case>                                   start at a case (with SVG_FUZZ_ITERATIONS=1: that case alone)
//   SVG_FUZZ_HEAVY=<factor>                                scale the heavy mutations (nesting, huge paths, fan-outs)
// A failure prints the seed, the case, the command that runs it again and a minimised input, written out as a
// regression fixture. A long run also reports, as `slow`, drawings of many curves drawn over one another: finding
// their profiles takes seconds (TODOS "Finding profiles among many overlapping curves takes seconds").
//
// Adding a regression case: save the printed fixture as tests/svg-fuzz/regressions/<what-broke>.json (`text` is the SVG,
// or a list of [chunk, times] pieces for a large one; `variant` a second spelling that must read the same; `params` the
// insert's other params; `budgetMs` a time budget; `what` why the case is kept). Every file there runs on every run.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PilotCadOps, type SketchView } from "../src/ops/cadops.js";
import type { ErrorCode, Result } from "../src/ops/errors.js";
import { insertDrawingParamsError, drawingInsertParams } from "../src/ops/svgops.js";
import { DEFAULT_TOLERANCE_MM, MAX_DPI, MIN_DPI, planSvgInsert } from "../src/sketch/drawing.js";
import { DrawingError, readSvgDrawing, svgElements, svgNothingToImport, svgSheetAt, type DrawingGeom } from "../src/sketch/svg.js";
import type { Vec2 } from "../src/kernel/types.js";
import { agentCall } from "./agent-call.js";
import { kernel, meta, must, solver } from "./support.js";
import { caseSeed, genParams, genSvg, mutate, Rng, seedCorpus } from "./svg-fuzz/generators.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REGRESSIONS = path.join(HERE, "svg-fuzz", "regressions");

const env = (k: string, d: number) => {
  const v = process.env[k];
  return v === undefined || v === "" ? d : Number(v);
};
const SEED = env("SVG_FUZZ_SEED", 20261213) >>> 0;
const ITERATIONS = env("SVG_FUZZ_ITERATIONS", 150);
const FROM = env("SVG_FUZZ_FROM", 0);
const HEAVY = env("SVG_FUZZ_HEAVY", 1);
/** A test's time: generous, as a long run can take a while. */
const TIMEOUT = Math.max(120_000, ITERATIONS * 4_000);
/** At most this many failing cases are minimised and reported per generator. */
const MAX_REPORTED = 5;

const TYPED: readonly ErrorCode[] = ["UnknownCommand", "Disabled", "BadParams", "Conflict", "UnresolvedReference", "KernelFailed", "EvaluationFailed"];

/** One input: the SVG text, a second spelling of it (generated only), the insert's other params, the sketch it goes
 *  into (0 an empty open sketch, 1 one holding a rectangle, 2 none open), and a time budget for each half of the
 *  checks. */
interface Case {
  readonly label: string;
  readonly text: string;
  readonly variant?: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly prefill: 0 | 1 | 2;
  readonly budgetMs?: number;
}

interface Problem {
  /** throws, untyped, committed, nondeterministic, replay, bounds, fit, spelling or slow. */
  readonly kind: string;
  readonly detail: string;
}

// ---------------------------------------------------------------------------------------------------------------------
// The properties.

const now = () => performance.now();
const errorText = (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}` : String(e));
/** Reads another text, so the reader's one-entry cache does not answer the next read. */
const bust = () => readSvgDrawing('<svg><line x1="0" y1="0" x2="1" y2="0"/></svg>');
const validDpi = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= MIN_DPI && v <= MAX_DPI;

/** Numbers equal to a part in 1e9 (the two spellings of a document may round differently only past that). */
function sameShape(a: unknown, b: unknown, at = ""): string | null {
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b)) ? null : `${at}: ${a} vs ${b}`;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return `${at}: ${a.length} items vs ${b.length}`;
    for (let i = 0; i < a.length; i++) {
      const d = sameShape(a[i], b[i], `${at}[${i}]`);
      if (d) return d;
    }
    return null;
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const ka = Object.keys(a).sort(), kb = Object.keys(b).sort();
    if (ka.join() !== kb.join()) return `${at}: keys ${ka.join()} vs ${kb.join()}`;
    for (const k of ka) {
      const d = sameShape((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${at}.${k}`);
      if (d) return d;
    }
    return null;
  }
  return a === b ? null : `${at}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`;
}

/** The pure functions: the reader, the sheet, the reason for nothing, the planner. */
function checkPure(c: Case, add: (kind: string, detail: string) => void): void {
  const dpi = validDpi(c.params["dpi"]) ? c.params["dpi"] : 96;
  const never = (what: string, f: () => unknown) => {
    try {
      f();
    } catch (e) {
      add("throws", `${what}: ${errorText(e)}`);
    }
  };
  /** The value, or the DrawingError's message; null (and a problem) for anything else thrown. */
  const outcome = (what: string, f: () => unknown): { value: unknown } | { refusal: string } | null => {
    try {
      return { value: f() };
    } catch (e) {
      if (e instanceof DrawingError) return { refusal: e.message };
      add("throws", `${what}: ${errorText(e)}`);
      return null;
    }
  };
  never("svgElements", () => svgElements(c.text));
  never("svgSheetAt", () => svgSheetAt(c.text, dpi));
  never("svgNothingToImport", () => svgNothingToImport(c.text));
  const read = () => outcome("readSvgDrawing", () => {
    const d = readSvgDrawing(c.text, dpi);
    return { geometry: d.geometry, elements: d.elements };
  });
  const first = read();
  bust();
  const again = read();
  if (first && again && JSON.stringify(first) !== JSON.stringify(again)) add("nondeterministic", "readSvgDrawing gave two answers");
  if (c.variant !== undefined && first) {
    bust();
    const other = outcome("readSvgDrawing (variant)", () => readSvgDrawing(c.variant!, dpi).geometry);
    if (other) {
      const d =
        "refusal" in first || "refusal" in other
          ? "refusal" in first && "refusal" in other && first.refusal === other.refusal
            ? null
            : `one spelling reads (${"refusal" in first ? first.refusal : "ok"}), the other (${"refusal" in other ? other.refusal : "ok"})`
          : sameShape((first.value as { geometry: unknown }).geometry, other.value, "geometry");
      if (d) add("spelling", `the two spellings read differently: ${d}`);
    }
  }
  const params = { text: c.text, ...c.params };
  if (insertDrawingParamsError("sketch.insert_svg", params) === null) {
    const plan = () => outcome("planSvgInsert", () => planSvgInsert(drawingInsertParams(params)));
    bust();
    const a = plan();
    bust();
    const b = plan();
    if (a && b && JSON.stringify(a) !== JSON.stringify(b)) add("nondeterministic", "planSvgInsert gave two answers");
  }
}

/** A session to insert into: an empty open sketch, one holding a rectangle, or none open. */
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

/** The sketch as replay and determinism compare it: its points and curves. */
const shapeOf = (ops: PilotCadOps) => {
  const v = ops.sketches().at(-1);
  return v ? JSON.stringify({ points: v.points, curves: v.curves }) : "no sketch";
};

/** What a call came to, to compare two runs of it. */
function outcomeOf(r: Result<unknown>, ops: PilotCadOps): string {
  if (!r.ok) return `${r.error.code}: ${r.error.what}`;
  const v = r.value as Record<string, unknown>;
  return JSON.stringify({ curves: v["curves"], texts: v["texts"], fixed: v["fixed"], info: v["info"], warnings: v["warnings"], created: v["created"], sketch: shapeOf(ops) });
}

/** The box of the curves `ids` of a sketch as drawn: lines by their ends, circles and arcs by their extent, ellipses by
 *  the square round their larger radius (as boundsOf), a control spline with one span along its curve, others by their
 *  points. */
function extentOf(v: SketchView, ids: ReadonlySet<string>): [Vec2, Vec2] | null {
  const pos = new Map(v.points.map((p) => [p.id, p.pos]));
  const at = (id: string): Vec2 => pos.get(id) ?? [NaN, NaN];
  let lo: Vec2 = [Infinity, Infinity], hi: Vec2 = [-Infinity, -Infinity];
  const add = (p: Vec2) => {
    lo = [Math.min(lo[0], p[0]), Math.min(lo[1], p[1])];
    hi = [Math.max(hi[0], p[0]), Math.max(hi[1], p[1])];
  };
  for (const c of v.curves) {
    if (!ids.has(c.id)) continue;
    switch (c.type) {
      case "line": add(at(c.start)), add(at(c.end)); break;
      case "circle": {
        const o = at(c.center);
        add([o[0] - c.r, o[1] - c.r]), add([o[0] + c.r, o[1] + c.r]);
        break;
      }
      case "arc": {
        const o = at(c.center), [a, b] = c.reversed ? [at(c.end), at(c.start)] : [at(c.start), at(c.end)];
        const r = Math.hypot(a[0] - o[0], a[1] - o[1]);
        const a0 = Math.atan2(a[1] - o[1], a[0] - o[0]);
        let a1 = Math.atan2(b[1] - o[1], b[0] - o[0]);
        while (a1 <= a0) a1 += 2 * Math.PI;
        add(a), add(b);
        for (let q = 0; q < 4; q++) {
          let d = (q * Math.PI) / 2;
          while (d < a0) d += 2 * Math.PI;
          if (d < a1) add([o[0] + Math.cos(d) * r, o[1] + Math.sin(d) * r]);
        }
        break;
      }
      case "ellipse": {
        const o = at(c.center), m = at(c.major);
        const r = Math.max(Math.hypot(m[0] - o[0], m[1] - o[1]), c.r);
        add([o[0] - r, o[1] - r]), add([o[0] + r, o[1] + r]);
        break;
      }
      case "spline": {
        const pts = c.points.map(at);
        if (c.control && pts.length === c.degree + 1) {
          // One Bézier span: points along it (de Casteljau), which lie inside any box that holds the curve.
          for (let i = 0; i <= 64; i++) {
            let q = pts.map((p): Vec2 => [p[0], p[1]]);
            const t = i / 64;
            while (q.length > 1) q = q.slice(1).map((p, k): Vec2 => [q[k]![0] + (p[0] - q[k]![0]) * t, q[k]![1] + (p[1] - q[k]![1]) * t]);
            add(q[0]!);
          }
        } else for (const p of pts) add(p);
        break;
      }
    }
  }
  return Number.isFinite(lo[0]) ? [lo, hi] : null;
}

/** Where the insert puts a point of the drawing (its rules, from sketch.insert_svg's params and the box and sheet
 *  sketch.drawing_bounds gives). */
function placementOf(p: Readonly<Record<string, unknown>>, box: readonly [Vec2, Vec2], sheet: readonly [Vec2, Vec2] | null): ((q: Vec2) => Vec2) | null {
  const [lo, hi] = p["size_from"] === "viewbox" ? (sheet ?? [null, null]) : box;
  if (!lo || !hi) return null;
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

/** Through the ops as an agent sends them: sketch.insert_svg, then sketch.drawing_bounds, replay, a second run, and
 *  the insert again at fit's auto_simplify. */
function checkOps(c: Case, add: (kind: string, detail: string) => void): void {
  const call = (ops: PilotCadOps, id: string, params: Record<string, unknown>): Result<unknown> | null => {
    try {
      return agentCall(ops, id, params, meta(ops, `fuzz ${id}`));
    } catch (e) {
      add("throws", `${id}: ${errorText(e)}`);
      return null;
    }
  };
  /** A refusal: a typed code, and nothing committed. */
  const refusal = (what: string, r: Result<unknown>, ops: PilotCadOps, before: string) => {
    if (r.ok) return;
    if (!TYPED.includes(r.error.code)) add("untyped", `${what}: ${r.error.code}: ${r.error.what}`);
    if (r.error.sideEffects !== "none" || stamp(ops) !== before) add("committed", `${what} refused (${r.error.code}) but committed: ${r.error.sideEffects}, ${before} → ${stamp(ops)}`);
  };
  const params = { text: c.text, ...c.params };
  const ops = session(c.prefill);
  const before = stamp(ops);
  const r = call(ops, "sketch.insert_svg", params);
  if (!r) return;
  refusal("sketch.insert_svg", r, ops, before);

  // The same call on a second session comes to the same.
  const twin = session(c.prefill);
  const r2 = call(twin, "sketch.insert_svg", params);
  if (r2 && outcomeOf(r, ops) !== outcomeOf(r2, twin)) add("nondeterministic", `sketch.insert_svg: ${outcomeOf(r, ops).slice(0, 300)} vs ${outcomeOf(r2, twin).slice(0, 300)}`);

  if (r.ok) {
    // A landed step replays from its log to the same sketch.
    try {
      const again = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
      if (shapeOf(again) !== shapeOf(ops)) add("replay", "the log replayed fresh gives another sketch");
    } catch (e) {
      add("replay", `replaying the log threw ${errorText(e)}`);
    }
  }

  const bp: Record<string, unknown> = { text: c.text, fit: true };
  if (c.params["dpi"] !== undefined) bp["dpi"] = c.params["dpi"];
  const atRead = stamp(ops);
  const b = call(ops, "sketch.drawing_bounds", bp);
  if (!b) return;
  refusal("sketch.drawing_bounds", b, ops, atRead);
  if (b.ok && stamp(ops) !== atRead) add("committed", "sketch.drawing_bounds (a read) moved the document");
  if (r.ok && !b.ok) add("bounds", `the insert landed but sketch.drawing_bounds refused: ${b.error.what}`);
  if (!b.ok) return;
  const box = b.value as { min: Vec2; max: Vec2; sheet?: { min: Vec2; max: Vec2 }; auto_simplify?: number };

  if (r.ok) {
    // The box sketch.drawing_bounds gives, placed as the insert places it, holds every curve the insert added.
    const created = new Set((r.value as { created?: { curves: readonly string[] } }).created?.curves ?? []);
    const placed = extentOf(ops.sketches().at(-1)!, created);
    const f = placementOf(c.params, [box.min, box.max], box.sheet ? [box.sheet.min, box.sheet.max] : null);
    if (placed && f) {
      const corners = [box.min, [box.max[0], box.min[1]], box.max, [box.min[0], box.max[1]]].map((q) => f(q as Vec2));
      const want: [Vec2, Vec2] = [
        [Math.min(...corners.map((q) => q[0])), Math.min(...corners.map((q) => q[1]))],
        [Math.max(...corners.map((q) => q[0])), Math.max(...corners.map((q) => q[1]))],
      ];
      // Ends within the join tolerance become one point, and the solve holds an arc's end on its circle: each moves a
      // point by up to the tolerance.
      const t = typeof c.params["tolerance"] === "number" && (c.params["tolerance"] as number) > 0 ? Math.min(10, Math.max(1e-9, c.params["tolerance"] as number)) : DEFAULT_TOLERANCE_MM;
      const size = Math.max(1, ...[...want, ...placed].flat().map(Math.abs));
      const eps = 3 * t + 1e-9 * size;
      const sides = [want[0][0] - placed[0][0], want[0][1] - placed[0][1], placed[1][0] - want[1][0], placed[1][1] - want[1][1]];
      if (sides.some((d) => d > eps)) add("bounds", `the curves inserted reach past drawing_bounds' box placed: ${JSON.stringify(placed)} vs ${JSON.stringify(want)} (by ${Math.max(...sides)})`);
      // With nothing left out, nothing turned and nothing simplified, and only lines, circles and arcs (whose box is
      // exact), it is their box.
      let geom: readonly DrawingGeom[] = [];
      try {
        geom = readSvgDrawing(c.text, validDpi(c.params["dpi"]) ? c.params["dpi"] : 96).geometry;
      } catch {
        // Read above: it landed.
      }
      const exact = geom.every((g) => g.kind === "line" || g.kind === "circle" || g.kind === "arc");
      const turned = typeof c.params["angle"] === "number" && (c.params["angle"] as number) % 360 !== 0;
      const simplified = typeof c.params["simplify"] === "number" && (c.params["simplify"] as number) > 0;
      if (exact && !turned && !simplified && created.size === geom.length && sides.some((d) => Math.abs(d) > eps)) {
        add("bounds", `the curves inserted (all of the drawing) do not fill drawing_bounds' box placed: ${JSON.stringify(placed)} vs ${JSON.stringify(want)}`);
      }
    }
  }

  // fit's auto_simplify is a distance the insert takes: on an empty sketch, at that distance, the insert is not refused
  // for the sketch's or the solver's limits (which all name `simplify`).
  if (box.auto_simplify !== undefined) {
    const fresh = session(0);
    const at0 = stamp(fresh);
    const fp: Record<string, unknown> = { text: c.text, simplify: box.auto_simplify };
    if (c.params["dpi"] !== undefined) fp["dpi"] = c.params["dpi"];
    const fr = call(fresh, "sketch.insert_svg", fp);
    if (fr) {
      refusal("sketch.insert_svg at auto_simplify", fr, fresh, at0);
      if (!fr.ok && fr.error.what.includes("`simplify`")) add("fit", `auto_simplify ${box.auto_simplify} is refused: ${fr.error.what}`);
    }
  }
}

let boundRead: number | undefined;
/** How long, in ms, a read takes that the element bound stops (a fan of references four wide and ten deep: 4^10 elements,
 *  past MAX_DRAWING_ITEMS), the median of three, measured once: a fixed amount of work, so its time is the machine's speed
 *  under the load it runs with. */
function boundReadMs(): number {
  if (boundRead !== undefined) return boundRead;
  let text = '<svg xmlns="http://www.w3.org/2000/svg"><defs><g id="a0"><line x1="0" y1="0" x2="1" y2="0"/></g>';
  for (let k = 1; k <= 10; k++) text += `<g id="a${k}">${[0, 1, 2, 3].map((j) => `<use href="#a${k - 1}" x="${j}"/>`).join("")}</g>`;
  text += '</defs><use href="#a10"/></svg>';
  const times = [0, 1, 2].map(() => {
    const t0 = now();
    expect(() => readSvgDrawing(text)).toThrow(/more than 1000000 elements/);
    return now() - t0;
  });
  return (boundRead = times.sort((a, b) => a - b)[1]!);
}

/** Every property of one case, each half within its time budget. */
function checkCase(c: Case): Problem[] {
  const problems: Problem[] = [];
  const add = (kind: string, detail: string) => problems.push({ kind, detail });
  // Generous: a run on a loaded machine must not fail for its load, only for a parse that grows out of proportion. The
  // budget is the case's own (or 3 s), or four of the bounded reads if more: a fixed 3 s failed the tokenizer-text-scan
  // regression on a loaded CI runner (4.7 s), which takes 0.5 s on an idle laptop; the bounded read takes 0.85 s there.
  const budget = Math.max(c.budgetMs ?? 3000, 4 * boundReadMs()) + c.text.length / 200;
  let t0 = now();
  checkPure(c, add);
  let took = now() - t0;
  if (took > budget) add("slow", `the reader and the planner took ${Math.round(took)} ms (budget ${Math.round(budget)} ms)`);
  t0 = now();
  checkOps(c, add);
  took = now() - t0;
  if (took > budget) add("slow", `the commands took ${Math.round(took)} ms (budget ${Math.round(budget)} ms)`);
  return problems;
}

// ---------------------------------------------------------------------------------------------------------------------
// Minimising and reporting a failure.

/** The shortest text (ddmin over its characters, within a time budget) on which `fails` still holds. */
function minimise(text: string, fails: (t: string) => boolean, budgetMs = 20_000): string {
  const t0 = now();
  let cur = text, n = 2;
  while (cur.length >= 2 && now() - t0 < budgetMs) {
    const chunk = Math.ceil(cur.length / n);
    let cut = false;
    for (let i = 0; i < n && now() - t0 < budgetMs; i++) {
      const next = cur.slice(0, i * chunk) + cur.slice((i + 1) * chunk);
      if (next !== cur && fails(next)) {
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
  return cur;
}

/** The report of a failing case: how to run it again, what failed, and the input minimised as a regression fixture. */
function report(generator: string, i: number, c: Case, problems: readonly Problem[]): string {
  const kinds = new Set(problems.map((p) => p.kind));
  const slow = kinds.has("slow");
  // A slow case is not minimised (each try is slow): its fixture is written by hand, compactly ([chunk, times]).
  const still = (t: string) => checkCase({ ...c, text: t }).some((p) => kinds.has(p.kind));
  const small = slow || c.variant !== undefined ? c.text : minimise(c.text, still);
  const fixture = { what: `${[...kinds].join(", ")}: ${problems[0]!.detail.slice(0, 200)}`, found: `SVG fuzz seed ${SEED}, ${generator} case ${i} (${c.label})`, text: slow ? `${c.text.length} characters: write it compactly` : small, ...(c.variant !== undefined ? { variant: c.variant } : {}), params: c.params, prefill: c.prefill };
  return [
    `SVG fuzz: seed ${SEED}, ${generator} case ${i} (${c.label}); run it again with SVG_FUZZ_SEED=${SEED} SVG_FUZZ_FROM=${i} SVG_FUZZ_ITERATIONS=1 bun run test tests/svg-fuzz.test.ts`,
    ...problems.slice(0, 8).map((p) => `  ${p.kind}: ${p.detail.slice(0, 600)}`),
    `  minimised input (${small.length} of ${c.text.length} characters): ${slow ? c.text.slice(0, 300) : small}`,
    `  as a regression fixture: ${JSON.stringify(fixture)}`,
  ].join("\n");
}

/** Runs the cases `make(i)` for i from FROM, and reports the failing ones. */
function run(generator: string, make: (i: number) => Case): string[] {
  const failures: string[] = [];
  for (let i = FROM; i < FROM + ITERATIONS && failures.length < MAX_REPORTED; i++) {
    const c = make(i);
    const problems = checkCase(c);
    if (problems.length) {
      const text = report(generator, i, c, problems);
      console.error(text);
      failures.push(text);
    }
    if (ITERATIONS > 1000 && (i - FROM) % 500 === 499) console.error(`SVG fuzz: ${generator} ${i - FROM + 1} of ${ITERATIONS} cases`);
  }
  return failures;
}

const prefillOf = (r: Rng): Case["prefill"] => (r.chance(0.8) ? 0 : r.chance(0.75) ? 1 : 2);

describe("SVG fuzzing", () => {
  // Value: protects=random well-formed SVGs (every element, attribute and path command the reader takes, in two
  // spellings) read, insert, replay and bound as they should; fails_when=a spelling SVG allows reads differently, or
  // any property in the header breaks; why_new=plan P2; seam=PilotCadOps through agentCall; no_claim=that the geometry
  // read is what a browser draws (the reader's own tests pin that).
  it(`generated SVGs (seed ${SEED}, ${ITERATIONS} cases)`, () => {
    expect(run("grammar", (i) => {
      const r = new Rng(caseSeed(SEED, i));
      const { text, variant } = genSvg(r);
      return { label: "grammar", text, variant, params: genParams(r), prefill: prefillOf(r) };
    })).toEqual([]);
  }, TIMEOUT);

  // Value: protects=a file nobody wrote for NuoCAD (broken, truncated, hostile numbers, deep nesting, huge paths,
  // reference bombs) is a typed refusal or a drawing, never a throw, a commit, a hang or a different answer twice;
  // fails_when=any property in the header breaks; why_new=plan P2; seam=PilotCadOps through agentCall; no_claim=what a
  // mutated file draws.
  it(`mutated SVGs (seed ${SEED}, ${ITERATIONS} cases)`, () => {
    const corpus = seedCorpus();
    expect(run("mutation", (i) => {
      const r = new Rng(caseSeed(SEED ^ 0x5bd1e995, i));
      const base = r.chance(0.25) ? genSvg(r).text : r.pick(corpus);
      const m = mutate(r, base, corpus, { heavy: HEAVY });
      return { label: m.label, text: m.text, params: r.chance(0.5) ? {} : genParams(r), prefill: prefillOf(r) };
    })).toEqual([]);
  }, TIMEOUT);

  // Value: protects=every input that ever failed stays fixed; fails_when=a fixed bug comes back; why_new=plan P2;
  // seam=as above; no_claim=none.
  it("replays every regression fixture", () => {
    const files = fs.readdirSync(REGRESSIONS).filter((f) => f.endsWith(".json")).sort();
    expect(files.length).toBeGreaterThan(0);
    const failures = files.flatMap((f) => {
      const x = JSON.parse(fs.readFileSync(path.join(REGRESSIONS, f), "utf8")) as { text: string | [string, number][]; variant?: string; params?: Record<string, unknown>; prefill?: 0 | 1 | 2; budgetMs?: number };
      const text = typeof x.text === "string" ? x.text : x.text.map(([s, n]) => s.repeat(n)).join("");
      const c: Case = { label: f, text, ...(x.variant !== undefined ? { variant: x.variant } : {}), params: x.params ?? {}, prefill: x.prefill ?? 0, ...(x.budgetMs !== undefined ? { budgetMs: x.budgetMs } : {}) };
      return checkCase(c).map((p) => `${f}: ${p.kind}: ${p.detail.slice(0, 400)}`);
    });
    expect(failures).toEqual([]);
  }, TIMEOUT);

  // Value: protects=reading and planning grow in proportion to the input; fails_when=a scan from each piece of the
  // file to its end, or a lookup among every point, makes them quadratic (four times the input, sixteen times the
  // time); why_new=plan P2; seam=none; no_claim=the constant factor.
  it("reads and plans in time that grows linearly with the input", () => {
    const read = (t: string) => {
      try {
        readSvgDrawing(t);
      } catch (e) {
        if (!(e instanceof DrawingError)) throw e;
      }
    };
    const plan = (t: string) => {
      try {
        planSvgInsert({ text: t });
      } catch (e) {
        if (!(e instanceof DrawingError)) throw e;
      }
    };
    const shapes: readonly (readonly [string, (n: number) => string, number, (t: string) => void])[] = [
      ["whitespace between elements", (n) => `<svg>${"<g/>\n".repeat(n)}</svg>`, 20_000, read],
      ["elements", (n) => `<svg>${'<line x1="0" y1="0" x2="1" y2="1"/>'.repeat(n)}</svg>`, 5_000, read],
      ["path data", (n) => `<svg><path d="M0 0${" l1 1".repeat(n)}"/></svg>`, 20_000, read],
      ["references in text", (n) => `<svg><text x="0" y="0">a${" &amp; b".repeat(n)}</text></svg>`, 20_000, read],
      ["comments", (n) => `<svg>${"<!-- c -->".repeat(n)}<line x1="0" y1="0" x2="1" y2="1"/></svg>`, 20_000, read],
      ["attributes", (n) => `<svg><path${Array.from({ length: n }, (_, i) => ` a${i}="1"`).join("")} d="M0 0 L1 1"/></svg>`, 5_000, read],
      ["ids", (n) => `<svg>${Array.from({ length: n }, (_, i) => `<g id="g${i}"/>`).join("")}<use href="#g0"/></svg>`, 5_000, read],
      ["points far outside the modelling range", (n) => `<svg>${Array.from({ length: n }, (_, i) => `<line x1="${1 + i / n}e307" y1="0" x2="${1 + i / n}e307" y2="1e307"/>`).join("")}</svg>`, 500, plan],
    ];
    const timeOf = (f: (t: string) => void, t: string) => {
      let best = Infinity;
      for (let k = 0; k < 3; k++) {
        bust();
        const t0 = now();
        f(t);
        best = Math.min(best, now() - t0);
      }
      return best;
    };
    // A quadratic shape is slow on every measurement; a busy machine (CI's few cores with the other test files running
    // beside this one, a collection pausing inside one sample) makes one measurement slow now and then. So a shape that
    // looks slow is measured twice more, and only one slow all three times is reported.
    const slow = shapes.flatMap(([name, make, n, f]) => {
      const smallText = make(n), largeText = make(4 * n);
      let seen = "";
      for (let attempt = 0; attempt < 3; attempt++) {
        const small = timeOf(f, smallText), large = timeOf(f, largeText);
        if (large <= 8 * small + 40) return [];
        seen = `${name}: ${small.toFixed(1)} ms at ${n}, ${large.toFixed(1)} ms at ${4 * n}`;
      }
      return [seen];
    });
    expect(slow).toEqual([]);
  }, TIMEOUT);
});
