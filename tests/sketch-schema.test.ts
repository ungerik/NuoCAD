// The JSON Schema of the sketch solver's requests and answers (src/kernel/generated/sketch.schema.json, made from
// kernel/api/src/sketch.rs), against what NuoCAD asks and the solver answers while recorded sessions are replayed. What it
// says of the other kernel's requests is in tests/kernel-api.test.ts.

import fs from "node:fs";
import path from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import { beforeAll, describe, expect, it } from "vitest";
import { compileWasm } from "../src/kernel/client/compile.js";
import { SketchKernel } from "../src/kernel/client/sketch.js";
import type { SketchRequest } from "../src/kernel/generated/sketch.js";
import { builtDesign } from "../src/ops/cadops.js";
import { LogPlayer } from "../src/ops/player.js";
import { KernelSolver, requestSketch, solvedState } from "../src/sketch/kernel-solver.js";
import { addCircle, addConstraint, addLineAt, emptySketch } from "../src/sketch/model.js";
import { SOLVER_FILE } from "../src/sketch/solver-file.js";
import { load } from "./sessions-recorded.js";
import { kernel } from "./support.js";

const root = path.resolve(import.meta.dirname, "..");
const schema = JSON.parse(fs.readFileSync(path.join(root, "src/kernel/generated/sketch.schema.json"), "utf8")) as { $defs: Record<string, { oneOf: { properties: Record<string, { const?: string }> }[] }> };
const ajv = new Ajv2020({ strict: false, validateFormats: false });
ajv.addSchema(schema, "sketch");
/** Why `value` does not fit a schema of the file; null where it does. */
const unfit = (value: unknown, at: string): string | null => {
  const fits = ajv.getSchema(`sketch#/$defs/${at}`);
  if (!fits) throw new Error(`no schema ${at}`);
  return fits(value) ? null : ajv.errorsText(fits.errors);
};
/** What the schema tells apart by the field `by`. */
const kindsOf = (type: string, by: string) => schema.$defs[type]!.oneOf.map((o) => o.properties[by]!.const!).sort();
const json = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** Sessions that draw with every curve and hold it with every constraint, drag, offset, pattern and fail to solve. */
const SESSIONS = ["constraints-wider", "curve-constraints", "dimension-angle-sign", "dimension-side-kept", "ellipses", "sketch-align-points", "sketch-constrain", "sketch-dimension-far", "sketch-draw", "sketch-drag-held-radius", "sketch-faults", "sketch-mixed", "sketch-offset", "sketch-offset-dimension", "sketch-pattern", "sketch-shapes", "sketch-solver", "splines"];

let asked: { request: SketchRequest; result: { ok: boolean; value?: unknown; failure?: unknown } }[] = [];
beforeAll(async () => {
  const real = await SketchKernel.load(await compileWasm(SOLVER_FILE));
  const run = ((request) => {
    const result = real.run(request);
    asked.push(json({ request, result }));
    return result;
  }) as SketchKernel["run"];
  const solver = new KernelSolver({ run, reproduction: (request, failure) => real.reproduction(request, failure) });
  for (const name of SESSIONS) {
    const { entries, assets } = load(path.join(root, `tests/sessions/${name}.nuocad`));
    const ops = new LogPlayer(kernel, solver, assets).at(entries, entries.length);
    for (const { model } of builtDesign(ops).sketches.values()) {
      solver.freedoms(structuredClone(model), solver.determined(structuredClone(model)));
    }
  }
  // What no recording above has: an angle between two lines, a gap between two radii, and a solve from the last state.
  const corner = emptySketch(), a = addLineAt(corner, { pos: [0, 0] }, { pos: [30, 0] }), b = addLineAt(corner, { pos: [0, 0] }, { pos: [20, 20] });
  addConstraint(corner, { kind: "angle", a: a.id, b: b.id, value: 1 });
  const inner = addCircle(corner, { pos: [90, 0] }, 5), outer = addCircle(corner, { pos: [90, 0] }, 9);
  addConstraint(corner, { kind: "radius_gap", a: inner.id, b: outer.id, value: 3 });
  solver.solve(corner);
  run({ op: "solveSketch", sketch: requestSketch(corner), solved: solvedState(corner) });
  // A 3D arc and a 3D line from its end: joined, the line held along an axis and its other end on a plane, and moved there.
  const spatial = {
    op: "solveWires",
    wires: [{ id: "w1", fit: [[0, 0, 0], [5, 5, 0], [10, 0, 0]], arc: true }, { id: "w2", fit: [[10, 0, 0], [10, 1, 20]] }, { id: "w3", fit: [[0, 0, 9], [1, 0, 9], [2, 1, 9], [3, 0, 9]], control: 3 }],
    constraints: [
      { id: "k1", kind: { type: "coincident", a: { wire: "w1", index: 2 }, b: { wire: "w2", index: 0 } } },
      { id: "k2", kind: { type: "along_axis", line: "w2", axis: "z" } },
      { id: "k3", kind: { type: "on_plane", point: { wire: "w2", index: 1 }, origin: [0, 0, 25], normal: [0, 0, 1] } },
    ],
  } satisfies SketchRequest;
  run(spatial);
  const from = { ...spatial, wires: [spatial.wires[0]!, { id: "w2", fit: [[10, 0, 0], [10, 0, 25]] }, spatial.wires[2]!] } satisfies SketchRequest;
  run({ ...from, moves: [{ point: { wire: "w2", index: 0 }, to: [12, 0, 0] }, { point: { wire: "w2", index: 1 }, to: [12, 0, 25] }] });
  run({ ...spatial, constraints: [...spatial.constraints, { id: "k4", kind: { type: "along_axis", line: "w2", axis: "x" } }] });
  run({ op: "crashSketch" });
});

describe("the schema of the sketch solver", () => {
  it("is held against every operation, curve and constraint it knows", () => {
    const sketches = asked.flatMap(({ request }) => ("sketch" in request ? [request.sketch] : []));
    const seen = (all: readonly string[]) => [...new Set(all)].sort();
    expect(seen(asked.map(({ request }) => request.op))).toEqual(kindsOf("SketchRequest", "op"));
    expect(seen(sketches.flatMap((s) => s.curves.map((c) => c.type)))).toEqual(kindsOf("SketchCurve", "type"));
    expect(seen(sketches.flatMap((s) => s.constraints.map((c) => c.kind.kind)))).toEqual(kindsOf("SketchConstraintKind", "kind"));
    // What a request has only at times.
    const solves = asked.flatMap(({ request }) => (request.op === "solveSketch" ? [request] : []));
    for (const field of ["hold", "holdRadii", "toward", "solved"] as const) expect(solves.some((s) => s[field] !== undefined), field).toBe(true);
    expect(sketches.some((s) => s.offsets)).toBe(true);
    expect(sketches.some((s) => s.groups?.some((g) => g.points.length))).toBe(true);
    expect(sketches.some((s) => s.curves.some((c) => c.type === "spline" && c.weights))).toBe(true);
    expect(seen(asked.flatMap(({ request }) => (request.op === "solveWires" ? request.constraints.map((c) => c.kind.type) : [])))).toEqual(kindsOf("WireConstraintKind", "type"));
    expect(asked.some(({ request, result }) => request.op === "solveSketch" && !result.ok), "a sketch that does not solve").toBe(true);
  });

  it("takes each request", () => {
    for (const { request } of asked) expect(unfit(request, "SketchRequest"), JSON.stringify(request)).toBeNull();
  });

  it("takes each answer, a failure among them", () => {
    for (const { request, result } of asked) {
      if (result.ok) {
        const { ok: _, ...done } = result;
        expect(unfit(done, "done"), request.op).toBeNull();
        expect(unfit(result.value, `answered.SketchAnswers/properties/${request.op}`), request.op).toBeNull();
      } else expect(unfit(result.failure, "failure"), request.op).toBeNull();
    }
  });

  it("refuses something else in any field", () => {
    const wrong = { wrong: true };
    /** `value` once for each of its fields, with something else in it. */
    const broken = (value: object) => Object.keys(value).map((k) => [k, { ...value, [k]: wrong }] as const);
    const once = new Set<string>();
    for (const { request, result } of asked) {
      for (const [k, r] of broken(request)) expect(unfit(r, "SketchRequest"), `${request.op}, ${k}`).not.toBeNull();
      expect(unfit(wrong, `answered.SketchAnswers/properties/${request.op}`), request.op).not.toBeNull();
      if (!result.ok) for (const [k, f] of broken(result.failure as object)) expect(unfit(f, "failure"), k).not.toBeNull();
      if (!("sketch" in request)) continue;
      for (const c of request.sketch.curves) {
        if (once.has(c.type)) continue;
        once.add(c.type);
        for (const [k, b] of broken(c)) expect(unfit(b, "SketchCurve"), `${c.type}, ${k}`).not.toBeNull();
      }
      for (const { kind } of request.sketch.constraints) {
        const form = `${kind.kind} ${Object.keys(kind).join()}`;
        if (once.has(form)) continue;
        once.add(form);
        for (const [k, b] of broken(kind)) expect(unfit(b, "SketchConstraintKind"), `${kind.kind}, ${k}`).not.toBeNull();
      }
    }
  });
});
